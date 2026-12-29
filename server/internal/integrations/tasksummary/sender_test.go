package summarytransport

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/integrations/dingtalk"
	"github.com/multica-ai/multica/server/internal/tasksummary"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type fakeInstallations struct {
	row    db.ChannelInstallation
	calls  int
	params db.GetChannelInstallationParams
	err    error
}

func (q *fakeInstallations) GetChannelInstallation(_ context.Context, p db.GetChannelInstallationParams) (db.ChannelInstallation, error) {
	q.calls++
	q.params = p
	return q.row, q.err
}
func summaryUUID(n byte) pgtype.UUID { return pgtype.UUID{Bytes: [16]byte{n}, Valid: true} }
func summaryTarget(kind string) tasksummary.Target {
	return tasksummary.Target{WorkspaceID: summaryUUID(1), AgentID: summaryUUID(2), InstallationID: summaryUUID(3), ChannelType: kind, ChatID: "123", ChatType: "p2p"}
}
func summaryRow(target tasksummary.Target) db.ChannelInstallation {
	return db.ChannelInstallation{ID: target.InstallationID, WorkspaceID: target.WorkspaceID, AgentID: target.AgentID, ChannelType: target.ChannelType, Status: "active"}
}
func identityOpen(b []byte) ([]byte, error) { return b, nil }

func TestCompletionSummarySupports(t *testing.T) {
	q := &fakeInstallations{}
	for _, kind := range []string{"feishu", "slack", "dingtalk", "telegram", "wecom", "unknown"} {
		if (&sender{q: q}).Supports(kind) || NewSender(nil, Config{}).Supports(kind) {
			t.Errorf("missing configuration supports %s", kind)
		}
	}
	s := &sender{q: q, cfg: Config{DingTalkOpen: identityOpen, DingTalkClient: dingtalk.NewClient(nil, ""), WecomSend: func(context.Context, tasksummary.Target, tasksummary.Summary) (string, error) { return "", nil }}}
	if !s.Supports("dingtalk") || !s.Supports("wecom") || s.Supports("slack") || s.Supports("telegram") {
		t.Fatal("product capability mismatch")
	}
	for _, kind := range []string{"slack", "telegram", "unknown"} {
		if _, err := s.Send(context.Background(), summaryTarget(kind), tasksummary.Summary{Markdown: "done"}); !errors.Is(err, ErrUnsupported) {
			t.Fatalf("unsupported %s: %v", kind, err)
		}
	}
}

func TestCompletionSummaryInstallationGuard(t *testing.T) {
	target := summaryTarget("wecom")
	for _, kind := range []string{"inactive", "workspace", "agent", "installation", "channel", "database", "valid"} {
		t.Run(kind, func(t *testing.T) {
			q := &fakeInstallations{row: summaryRow(target)}
			switch kind {
			case "inactive":
				q.row.Status = "revoked"
			case "workspace":
				q.row.WorkspaceID = summaryUUID(9)
			case "agent":
				q.row.AgentID = summaryUUID(9)
			case "installation":
				q.row.ID = summaryUUID(9)
			case "channel":
				q.row.ChannelType = "slack"
			case "database":
				q.err = errors.New("private-db-details")
			}
			calls := 0
			s := &sender{q: q, cfg: Config{WecomSend: func(_ context.Context, got tasksummary.Target, summary tasksummary.Summary) (string, error) {
				calls++
				if got.ChatID != target.ChatID || got.ChatType != target.ChatType {
					t.Fatal("wrong target")
				}
				return "", nil
			}}}
			_, err := s.Send(context.Background(), target, tasksummary.Summary{Title: "Task", Markdown: "done"})
			if kind == "valid" {
				if err != nil || calls != 1 {
					t.Fatalf("valid target: %v, calls %d", err, calls)
				}
			} else if !errors.Is(err, ErrInvalidTarget) || calls != 0 {
				t.Fatalf("guard: %v, calls %d", err, calls)
			}
			if q.calls != 1 || q.params.ID != target.InstallationID || q.params.ChannelType != target.ChannelType {
				t.Fatal("installation not reloaded with exact scope")
			}
		})
	}
}

func TestCompletionSummaryReloadsAndRedacts(t *testing.T) {
	target := summaryTarget("wecom")
	q := &fakeInstallations{row: summaryRow(target)}
	s := &sender{q: q, cfg: Config{WecomSend: func(context.Context, tasksummary.Target, tasksummary.Summary) (string, error) {
		return "", errors.New("token=private-secret")
	}}}
	_, err := s.Send(context.Background(), target, tasksummary.Summary{Markdown: "done"})
	if !errors.Is(err, ErrSendFailed) || strings.Contains(err.Error(), "private-secret") {
		t.Fatalf("provider error not redacted: %v", err)
	}
	q.row.Status = "revoked"
	_, err = s.Send(context.Background(), target, tasksummary.Summary{Markdown: "done"})
	if !errors.Is(err, ErrInvalidTarget) || q.calls != 2 {
		t.Fatal("revoked installation was cached")
	}
}

func TestCompletionSummaryHTTPProvider(t *testing.T) {
	for _, outcome := range []string{"success", "http", "ack", "missing"} {
		t.Run(outcome, func(t *testing.T) {
			sends := 0
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				if r.URL.Path == "/v1.0/oauth2/accessToken" {
					_, _ = io.WriteString(w, `{"accessToken":"access","expireIn":7200}`)
					return
				}
				sends++
				body, _ := io.ReadAll(r.Body)
				if strings.Contains(string(body), "credential-cipher") {
					t.Error("encrypted credentials leaked in message")
				}
				if outcome == "http" {
					w.WriteHeader(403)
					_, _ = io.WriteString(w, `{"code":"Forbidden","message":"denied"}`)
					return
				}
				var payload map[string]any
				_ = json.Unmarshal(body, &payload)
				if r.URL.Path != "/v1.0/robot/oToMessages/batchSend" || payload["userIds"].([]any)[0] != "staff" || !strings.Contains(payload["msgParam"].(string), "Task") {
					t.Error("wrong dingtalk message")
				}
				switch outcome {
				case "ack":
					_, _ = io.WriteString(w, `{"code":"Forbidden","message":"denied"}`)
				case "missing":
					_, _ = io.WriteString(w, `{}`)
				default:
					_, _ = io.WriteString(w, `{"processQueryKey":"key"}`)
				}
			}))
			defer srv.Close()
			target := summaryTarget("dingtalk")
			target.Config = json.RawMessage(`{"conversation_type":"1","conversation_id":"123","staff_id":"staff"}`)
			q := &fakeInstallations{row: summaryRow(target)}
			encrypted := base64.StdEncoding.EncodeToString([]byte("credential-cipher"))
			q.row.Config = []byte(`{"app_id":"app","app_secret_encrypted":"` + encrypted + `"}`)
			open := func(b []byte) ([]byte, error) {
				if string(b) != "credential-cipher" {
					t.Error("wrong ciphertext")
				}
				return []byte("provider-secret"), nil
			}
			s := &sender{q: q, cfg: Config{DingTalkOpen: open, DingTalkClient: dingtalk.NewClient(srv.Client(), srv.URL)}}
			id, err := s.Send(context.Background(), target, tasksummary.Summary{Title: "Task", Markdown: "**done**"})
			if outcome == "success" {
				if err != nil || id == "" {
					t.Fatalf("send: %q %v", id, err)
				}
			} else if err == nil {
				t.Fatal("provider failure acknowledged as success")
			}
			if sends != 1 {
				t.Fatalf("send count %d", sends)
			}
			if err != nil && strings.Contains(err.Error(), "provider-secret") {
				t.Fatal("credential leaked")
			}
		})
	}
}
