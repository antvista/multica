package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/tasksummary"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

type fakeCompletionSender struct {
	calls                int
	err                  error
	target               tasksummary.Target
	summary              tasksummary.Summary
	errorsByInstallation map[pgtype.UUID]error
	callsByInstallation  map[pgtype.UUID]int
}

func (s *fakeCompletionSender) Supports(kind string) bool {
	return kind == "wecom" || kind == "feishu" || kind == "dingtalk"
}
func (s *fakeCompletionSender) Send(_ context.Context, target tasksummary.Target, summary tasksummary.Summary) (string, error) {
	s.calls++
	s.target, s.summary = target, summary
	if s.callsByInstallation == nil {
		s.callsByInstallation = make(map[pgtype.UUID]int)
	}
	s.callsByInstallation[target.InstallationID]++
	if err := s.errorsByInstallation[target.InstallationID]; err != nil {
		return "", err
	}
	return "confirmed-message", s.err
}

func TestCompletionSummaryDecodeWireIssueMetadata(t *testing.T) {
	ws := pgtype.UUID{Bytes: [16]byte{1}, Valid: true}
	issue := pgtype.UUID{Bytes: [16]byte{2}, Valid: true}
	updated := time.Now().UTC()
	for _, tc := range []struct {
		name                 string
		metadata, properties any
	}{
		{"metadata object", map[string]any{"source": "channel"}, nil},
		{"properties object", nil, map[string]any{"verified": true}},
		{"empty objects", map[string]any{}, map[string]any{}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			data, err := json.Marshal(map[string]any{
				"issue":          map[string]any{"id": util.UUIDToString(issue), "workspace_id": util.UUIDToString(ws), "status": "done", "revision": 6, "updated_at": updated.Format(time.RFC3339Nano), "metadata": tc.metadata, "properties": tc.properties},
				"status_changed": true, "prev_status": "in_progress",
			})
			if err != nil {
				t.Fatal(err)
			}
			payload, err := decodeCompletionSummaryTransition(data)
			if err != nil {
				t.Fatalf("valid completion event rejected: %v", err)
			}
			if payload.Issue.ID != issue || payload.Issue.WorkspaceID != ws || payload.Issue.Status != "done" || payload.Issue.Revision != 6 || !payload.Issue.UpdatedAt.Time.Equal(updated) || !payload.Changed || payload.Previous != "in_progress" {
				t.Fatalf("transition fields changed: %+v", payload)
			}
		})
	}
}

func TestCompletionSummaryDecodeDatabaseIssue(t *testing.T) {
	issue := db.Issue{ID: pgtype.UUID{Bytes: [16]byte{2}, Valid: true}, WorkspaceID: pgtype.UUID{Bytes: [16]byte{1}, Valid: true}, Status: "done", Revision: 2, Metadata: []byte(`{"source":"channel"}`), Properties: []byte(`{"verified":true}`)}
	data, err := json.Marshal(map[string]any{"issue": issue, "status_changed": true, "prev_status": "in_progress"})
	if err != nil {
		t.Fatal(err)
	}
	payload, err := decodeCompletionSummaryTransition(data)
	if err != nil || payload.Issue.ID != issue.ID || payload.Issue.Revision != issue.Revision {
		t.Fatalf("database event=%+v error=%v", payload, err)
	}
}

func TestCompletionSummaryReportsMalformedTransition(t *testing.T) {
	s := NewCompletionSummaryService(nil, nil, "")
	err := s.enqueue(context.Background(), events.Event{Payload: map[string]any{"issue": map[string]any{"id": "not-a-uuid", "status": "done"}, "status_changed": true, "prev_status": "in_progress"}})
	if err == nil {
		t.Fatal("malformed completion event was silently ignored")
	}
}

func TestCompletionSummaryIgnoresNonCompletionEvents(t *testing.T) {
	ws := pgtype.UUID{Bytes: [16]byte{1}, Valid: true}
	for _, tc := range []struct {
		name, previous, status string
		changed                bool
	}{
		{"progress", "todo", "in_progress", true},
		{"blocked", "in_progress", "blocked", true},
		{"cancelled", "in_progress", "cancelled", true},
		{"dispatch ended", "in_progress", "in_progress", false},
		{"edit done", "done", "done", false},
		{"already done", "done", "done", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := NewCompletionSummaryService(nil, nil, "")
			e := events.Event{WorkspaceID: util.UUIDToString(ws), Payload: map[string]any{
				"issue":          db.Issue{ID: pgtype.UUID{Bytes: [16]byte{2}, Valid: true}, WorkspaceID: ws, Status: tc.status},
				"status_changed": tc.changed, "prev_status": tc.previous,
			}}
			if err := s.enqueue(context.Background(), e); err != nil {
				t.Fatal(err)
			}
		})
	}
}

type completionFixture struct {
	rows                                *testutil.Fixture
	service                             *CompletionSummaryService
	sender                              *fakeCompletionSender
	agent, session, installation, issue string
}

func newCompletionFixture(t *testing.T, squad bool) *completionFixture {
	t.Helper()
	pool := sharedTestPool(t)
	rows := testutil.New(pool, "", "")
	suffix := fmt.Sprint(time.Now().UnixNano())
	rows.UserID = rows.User(t, "summary user", "summary-"+suffix+"@test.invalid")
	rows.WorkspaceID = rows.Workspace(t, "summary workspace", "summary-"+suffix, testutil.Cols{"issue_prefix": "SUM"})
	agent := rows.Agent(t, "summary leader", "")
	session := rows.ChatSession(t, agent, testutil.Cols{"title": "Verified chat"})
	installation := rows.Insert(t, "channel_installation", testutil.Cols{"workspace_id": rows.WorkspaceID, "agent_id": agent, "channel_type": "wecom", "installer_user_id": rows.UserID, "status": "active", "config": testutil.Raw("'{}'::jsonb")})
	rows.Insert(t, "channel_chat_session_binding", testutil.Cols{"chat_session_id": session, "installation_id": installation, "channel_type": "wecom", "channel_chat_id": "verified-chat", "chat_type": "group"})
	assigneeType, assignee := "agent", agent
	if squad {
		assigneeType, assignee = "squad", rows.Squad(t, "summary squad", agent)
	}
	issue := rows.Issue(t, "Completed work", testutil.Cols{"status": "in_progress", "assignee_type": assigneeType, "assignee_id": assignee})
	rows.Task(t, agent, testutil.Cols{"issue_id": issue, "status": "completed", "result": testutil.Raw(`'{"summary":"Existing final result"}'::jsonb`), "completed_at": testutil.Raw("now()")})
	rows.Cleanup(t, "DELETE FROM agent_completion_summary WHERE workspace_id=$1", rows.WorkspaceID)
	rows.Cleanup(t, "DELETE FROM completion_summary_delivery WHERE workspace_id=$1", rows.WorkspaceID)
	svc := NewCompletionSummaryService(db.New(pool), pool, "https://multica.test")
	sender := &fakeCompletionSender{}
	svc.SetSender(sender)
	return &completionFixture{rows: rows, service: svc, sender: sender, agent: agent, session: session, installation: installation, issue: issue}
}
func (f *completionFixture) enable(t *testing.T, enabled bool) {
	t.Helper()
	_, err := f.service.queries.PutAgentCompletionSummary(context.Background(), db.PutAgentCompletionSummaryParams{WorkspaceID: util.MustParseUUID(f.rows.WorkspaceID), AgentID: util.MustParseUUID(f.agent), InstallationID: util.MustParseUUID(f.installation), Enabled: enabled, TargetID: util.MustParseUUID(f.session)})
	if err != nil {
		t.Fatal(err)
	}
}
func (f *completionFixture) complete(t *testing.T, status string) events.Event {
	t.Helper()
	f.rows.Exec(t, "UPDATE issue SET status=$2,revision=revision+1,updated_at=now() WHERE id=$1", f.issue, status)
	issue, err := f.service.queries.GetIssue(context.Background(), util.MustParseUUID(f.issue))
	if err != nil {
		t.Fatal(err)
	}
	return events.Event{Type: protocol.EventIssueUpdated, WorkspaceID: f.rows.WorkspaceID, Payload: map[string]any{"issue": issue, "status_changed": true, "prev_status": "in_progress"}}
}
func (f *completionFixture) delivery(t *testing.T) db.CompletionSummaryDelivery {
	t.Helper()
	d, err := f.service.queries.GetLatestCompletionSummaryDelivery(context.Background(), db.GetLatestCompletionSummaryDeliveryParams{WorkspaceID: util.MustParseUUID(f.rows.WorkspaceID), AgentID: util.MustParseUUID(f.agent), InstallationID: util.MustParseUUID(f.installation)})
	if err != nil {
		t.Fatal(err)
	}
	return d
}

func TestCompletionSummaryWireEventEnqueues(t *testing.T) {
	f := newCompletionFixture(t, false)
	f.enable(t, true)
	e := f.complete(t, "done")
	data, err := json.Marshal(e.Payload)
	if err != nil {
		t.Fatal(err)
	}
	var payload struct {
		Issue    map[string]any `json:"issue"`
		Changed  bool           `json:"status_changed"`
		Previous string         `json:"prev_status"`
	}
	if err = json.Unmarshal(data, &payload); err != nil {
		t.Fatal(err)
	}
	payload.Issue["metadata"] = map[string]any{}
	payload.Issue["properties"] = map[string]any{"source": "channel"}
	e.Payload = payload
	if err = f.service.enqueue(context.Background(), e); err != nil {
		t.Fatal(err)
	}
	if d := f.delivery(t); d.Status != "pending" || d.IssueID != util.MustParseUUID(f.issue) {
		t.Fatalf("wire event was not queued: %+v", d)
	}
	f.service.tick(context.Background())
	if d := f.delivery(t); d.Status != "sent" || f.sender.calls != 1 {
		t.Fatalf("wire completion was not delivered: %+v calls=%d", d, f.sender.calls)
	}
}

func TestCompletionSummaryOptInDoneAndDeduplication(t *testing.T) {
	for _, squad := range []bool{false, true} {
		t.Run(fmt.Sprintf("squad=%v", squad), func(t *testing.T) {
			f := newCompletionFixture(t, squad)
			e := f.complete(t, "done")
			if err := f.service.enqueue(context.Background(), e); err != nil {
				t.Fatal(err)
			}
			if n := f.rows.Count(t, "SELECT count(*) FROM completion_summary_delivery WHERE workspace_id=$1", f.rows.WorkspaceID); n != 0 {
				t.Fatal("default off enqueued a summary")
			}
			f.enable(t, true)
			if err := f.service.enqueue(context.Background(), e); err != nil {
				t.Fatal(err)
			}
			if n := f.rows.Count(t, "SELECT count(*) FROM completion_summary_delivery WHERE workspace_id=$1", f.rows.WorkspaceID); n != 0 {
				t.Fatal("enabling backfilled an old completion")
			}
			f.rows.Exec(t, "UPDATE issue SET status='in_progress' WHERE id=$1", f.issue)
			e = f.complete(t, "done")
			for range 2 {
				if err := f.service.enqueue(context.Background(), e); err != nil {
					t.Fatal(err)
				}
			}
			if n := f.rows.Count(t, "SELECT count(*) FROM completion_summary_delivery WHERE workspace_id=$1", f.rows.WorkspaceID); n != 1 {
				t.Fatalf("duplicate events produced %d deliveries", n)
			}
			f.service.tick(context.Background())
			d := f.delivery(t)
			if d.Status != "sent" || !d.DeliveredAt.Valid || f.sender.calls != 1 || f.sender.target.AgentID != util.MustParseUUID(f.agent) || f.sender.target.ChatID != "verified-chat" {
				t.Fatalf("delivery=%+v calls=%d target=%+v", d, f.sender.calls, f.sender.target)
			}
			f.rows.Exec(t, "UPDATE issue SET status='in_progress' WHERE id=$1", f.issue)
			if err := f.service.enqueue(context.Background(), f.complete(t, "done")); err != nil {
				t.Fatal(err)
			}
			f.service.tick(context.Background())
			if f.sender.calls != 2 {
				t.Fatal("reopened task did not produce a new completion")
			}
		})
	}
}

func TestCompletionSummaryFailureRetryAndRevocation(t *testing.T) {
	for _, change := range []string{"disable", "unbind", "reopen", "failure"} {
		t.Run(change, func(t *testing.T) {
			f := newCompletionFixture(t, false)
			f.enable(t, true)
			if err := f.service.enqueue(context.Background(), f.complete(t, "done")); err != nil {
				t.Fatal(err)
			}
			switch change {
			case "disable":
				f.enable(t, false)
			case "unbind":
				f.rows.Exec(t, "UPDATE channel_chat_session_binding SET retired_at=now() WHERE chat_session_id=$1", f.session)
			case "reopen":
				f.rows.Exec(t, "UPDATE issue SET status='in_progress' WHERE id=$1", f.issue)
			case "failure":
				f.sender.err = errors.New("provider failure")
			}
			f.service.tick(context.Background())
			d := f.delivery(t)
			if change != "failure" {
				if d.Status != "cancelled" || f.sender.calls != 0 {
					t.Fatalf("revoked delivery=%+v calls=%d", d, f.sender.calls)
				}
				return
			}
			if d.Status != "failed" || d.DeliveredAt.Valid || !d.LastError.Valid {
				t.Fatalf("failed send was recorded as successful: %+v", d)
			}
			f.sender.err = nil
			n, err := f.service.queries.RetryCompletionSummaryDelivery(context.Background(), db.RetryCompletionSummaryDeliveryParams{ID: d.ID, WorkspaceID: d.WorkspaceID, AgentID: d.AgentID, InstallationID: d.InstallationID})
			if err != nil || n != 1 {
				t.Fatalf("retry rows=%d err=%v", n, err)
			}
			f.service.tick(context.Background())
			d = f.delivery(t)
			if d.Status != "sent" || d.Attempts != 2 || f.sender.calls != 2 {
				t.Fatalf("retried delivery=%+v calls=%d", d, f.sender.calls)
			}
		})
	}
}

func TestCompletionSummarySelectsEveryEnabledBinding(t *testing.T) {
	uuid := func(n byte) pgtype.UUID { return pgtype.UUID{Bytes: [16]byte{n}, Valid: true} }
	completed := pgtype.Timestamptz{Time: time.Now(), Valid: true}
	earlier := pgtype.Timestamptz{Time: completed.Time.Add(-time.Minute), Valid: true}
	later := pgtype.Timestamptz{Time: completed.Time.Add(time.Minute), Valid: true}
	settings := []db.AgentCompletionSummary{
		{InstallationID: uuid(1), TargetID: uuid(11), Enabled: true, EnabledAt: earlier},
		{InstallationID: uuid(2), TargetID: uuid(12), Enabled: true, EnabledAt: earlier},
		{InstallationID: uuid(3), TargetID: uuid(13), Enabled: false, EnabledAt: earlier},
		{InstallationID: uuid(4), TargetID: uuid(14), Enabled: true, EnabledAt: later},
		{InstallationID: uuid(5), TargetID: uuid(15), Enabled: true, EnabledAt: earlier},
	}
	targets := []db.ListCompletionSummaryTargetsRow{
		{InstallationID: uuid(1), ChatSessionID: uuid(11), ChannelType: "feishu"},
		{InstallationID: uuid(2), ChatSessionID: uuid(12), ChannelType: "wecom"},
		{InstallationID: uuid(3), ChatSessionID: uuid(13), ChannelType: "dingtalk"},
		{InstallationID: uuid(4), ChatSessionID: uuid(14), ChannelType: "feishu"},
		{InstallationID: uuid(5), ChatSessionID: uuid(15), ChannelType: "telegram"},
		{InstallationID: uuid(6), ChatSessionID: uuid(11), ChannelType: "feishu"},
	}
	s := NewCompletionSummaryService(nil, nil, "")
	s.SetSender(&fakeCompletionSender{})
	got := s.enabledTargets(settings, targets, completed)
	if len(got) != 2 || got[0].InstallationID != uuid(1) || got[1].InstallationID != uuid(2) {
		t.Fatalf("enabled recipients=%+v", got)
	}
	settings[0].Enabled = false
	got = s.enabledTargets(settings, targets, completed)
	if len(got) != 1 || got[0].InstallationID != uuid(2) {
		t.Fatalf("disabling one binding affected another: %+v", got)
	}
	settings[0].Enabled = true
	settings[0].TargetID = uuid(12)
	if got = s.enabledTargets(settings, targets, completed); len(got) != 1 || got[0].InstallationID != uuid(2) {
		t.Fatalf("foreign target accepted: %+v", got)
	}
	if got = s.enabledTargets(settings, targets, pgtype.Timestamptz{}); len(got) != 0 {
		t.Fatalf("missing completion time generated recipients: %+v", got)
	}
}

func TestCompletionSummaryMultipleBindingsFailIndependently(t *testing.T) {
	f := newCompletionFixture(t, false)
	ctx := context.Background()
	f.enable(t, true)
	session := f.rows.ChatSession(t, f.agent)
	installation := f.rows.Insert(t, "channel_installation", testutil.Cols{"workspace_id": f.rows.WorkspaceID, "agent_id": f.agent, "channel_type": "feishu", "installer_user_id": f.rows.UserID, "status": "active", "config": testutil.Raw("'{}'::jsonb")})
	f.rows.Insert(t, "channel_chat_session_binding", testutil.Cols{"chat_session_id": session, "installation_id": installation, "channel_type": "feishu", "channel_chat_id": "second-chat", "chat_type": "group"})
	ws, agent, second := util.MustParseUUID(f.rows.WorkspaceID), util.MustParseUUID(f.agent), util.MustParseUUID(installation)
	if _, err := f.service.queries.PutAgentCompletionSummary(ctx, db.PutAgentCompletionSummaryParams{WorkspaceID: ws, AgentID: agent, InstallationID: second, Enabled: true, TargetID: util.MustParseUUID(session)}); err != nil {
		t.Fatal(err)
	}
	e := f.complete(t, "done")
	for range 2 {
		if err := f.service.enqueue(ctx, e); err != nil {
			t.Fatal(err)
		}
	}
	if n := f.rows.Count(t, "SELECT count(*) FROM completion_summary_delivery WHERE workspace_id=$1", f.rows.WorkspaceID); n != 2 {
		t.Fatalf("duplicate event produced %d deliveries, want two bindings", n)
	}
	f.sender.errorsByInstallation = map[pgtype.UUID]error{util.MustParseUUID(f.installation): errors.New("first binding failed")}
	f.service.tick(ctx)
	first := f.delivery(t)
	other, err := f.service.queries.GetLatestCompletionSummaryDelivery(ctx, db.GetLatestCompletionSummaryDeliveryParams{WorkspaceID: ws, AgentID: agent, InstallationID: second})
	if err != nil || first.Status != "failed" || other.Status != "sent" || f.sender.callsByInstallation[second] != 1 {
		t.Fatalf("independent outcomes first=%+v second=%+v err=%v", first, other, err)
	}
	n, err := f.service.queries.RetryCompletionSummaryDelivery(ctx, db.RetryCompletionSummaryDeliveryParams{ID: first.ID, WorkspaceID: ws, AgentID: agent, InstallationID: second})
	if err != nil || n != 0 {
		t.Fatalf("foreign binding retry rows=%d err=%v", n, err)
	}
	delete(f.sender.errorsByInstallation, first.InstallationID)
	n, err = f.service.queries.RetryCompletionSummaryDelivery(ctx, db.RetryCompletionSummaryDeliveryParams{ID: first.ID, WorkspaceID: ws, AgentID: agent, InstallationID: first.InstallationID})
	if err != nil || n != 1 {
		t.Fatalf("own binding retry rows=%d err=%v", n, err)
	}
	f.service.tick(ctx)
	if first = f.delivery(t); first.Status != "sent" || f.sender.callsByInstallation[second] != 1 {
		t.Fatalf("retry affected the successful binding: first=%+v second calls=%d", first, f.sender.callsByInstallation[second])
	}
	f.enable(t, false)
	f.rows.Exec(t, "UPDATE issue SET status='in_progress' WHERE id=$1", f.issue)
	if err = f.service.enqueue(ctx, f.complete(t, "done")); err != nil {
		t.Fatal(err)
	}
	f.service.tick(ctx)
	if f.sender.callsByInstallation[second] != 2 || f.sender.callsByInstallation[first.InstallationID] != 2 {
		t.Fatalf("disabled binding changed another: calls=%+v", f.sender.callsByInstallation)
	}
}

func TestCompletionSummaryCustomDoneAndWorkspaceScope(t *testing.T) {
	f := newCompletionFixture(t, false)
	f.rows.Insert(t, "issue_status", testutil.Cols{"workspace_id": f.rows.WorkspaceID, "key": "verified_done", "name": "Verified", "category": "done", "color": "#123456"})
	f.enable(t, true)
	e := f.complete(t, "verified_done")
	wrong := e
	wrong.WorkspaceID = "00000000-0000-4000-8000-000000000999"
	if err := f.service.enqueue(context.Background(), wrong); err != nil {
		t.Fatal(err)
	}
	if n := f.rows.Count(t, "SELECT count(*) FROM completion_summary_delivery WHERE workspace_id=$1", f.rows.WorkspaceID); n != 0 {
		t.Fatal("cross-workspace event enqueued a summary")
	}
	if err := f.service.enqueue(context.Background(), e); err != nil {
		t.Fatal(err)
	}
	f.service.tick(context.Background())
	if d := f.delivery(t); d.Status != "sent" {
		t.Fatalf("custom done delivery=%+v", d)
	}
}
