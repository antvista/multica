package handler

import (
	"context"
	"net/http"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

func TestIssueReviewInboxLifecycle(t *testing.T) {
	issueID := dbfx.Issue(t, "Review inbox", testutil.Cols{"revision": 1})
	h := *testHandler
	h.Bus = events.New()
	newEvents, archiveEvents := 0, 0
	h.Bus.Subscribe(protocol.EventInboxNew, func(event events.Event) {
		newEvents++
		if event.WorkspaceID != testWorkspaceID || event.ActorID != testUserID {
			t.Error("wrong event scope or actor")
		}
		if dbfx.Count(t, "SELECT count(*) FROM inbox_item WHERE issue_id=$1 AND type='review_requested' AND archived=false", issueID) != 1 {
			t.Error("new event before commit")
		}
	})
	h.Bus.Subscribe(protocol.EventInboxArchived, func(event events.Event) { archiveEvents++ })
	body := evidenceBody(1, "a", "aaaaaaaa-1111-4111-8111-111111111111")
	var evidence map[string]any
	testutil.Call(t, h.CreateIssueEvidence, reviewRequest("POST", issueID, "/evidence", body)).Want(http.StatusCreated).JSON(&evidence)
	testutil.Call(t, h.CreateIssueEvidence, reviewRequest("POST", issueID, "/evidence", body)).Want(http.StatusOK)
	if newEvents != 1 {
		t.Fatalf("new events=%d, want 1", newEvents)
	}
	var recipient, actor, reference string
	dbfx.QueryRow(t, "SELECT recipient_id::text,actor_id::text,details->>'evidence_id' FROM inbox_item WHERE issue_id=$1 AND type='review_requested'", issueID).Scan(&recipient, &actor, &reference)
	if recipient != testUserID || actor != testUserID || reference != evidence["id"] {
		t.Fatal("inbox not bound to designated reviewer/evidence")
	}
	unrelated := dbfx.Insert(t, "inbox_item", testutil.Cols{"workspace_id": testWorkspaceID, "recipient_type": "member", "recipient_id": testUserID, "issue_id": issueID, "type": "review_requested", "severity": "attention", "title": "Other evidence", "details": `{"evidence_id":"other"}`})
	decision := map[string]any{"evidence_id": evidence["id"], "issue_revision": 1, "version": "a", "conclusion": "confirmed", "reason": "Checked", "client_request_id": "bbbbbbbb-1111-4111-8111-111111111111"}
	testutil.Call(t, h.CreateIssueReviewDecision, reviewRequest("POST", issueID, "/review-decisions", decision)).Want(http.StatusCreated)
	testutil.Call(t, h.CreateIssueReviewDecision, reviewRequest("POST", issueID, "/review-decisions", decision)).Want(http.StatusOK)
	if archiveEvents != 1 {
		t.Fatalf("archive events=%d, want 1", archiveEvents)
	}
	if dbfx.Count(t, "SELECT count(*) FROM inbox_item WHERE issue_id=$1 AND details->>'evidence_id'=$2 AND archived=true", issueID, evidence["id"]) != 1 {
		t.Fatal("matching evidence notification not archived")
	}
	if dbfx.Count(t, "SELECT count(*) FROM inbox_item WHERE id=$1 AND archived=false", unrelated) != 1 {
		t.Fatal("unrelated notification archived")
	}
}

func TestIssueReviewInboxFailureRollsBackEvidence(t *testing.T) {
	issueID := dbfx.Issue(t, "Inbox rollback", testutil.Cols{"revision": 1})
	h := *testHandler
	h.Bus = events.New()
	h.TxStarter = reviewFailureStarter{txStarter: h.TxStarter, match: "CreateInboxItem"}
	count := 0
	h.Bus.Subscribe(protocol.EventInboxNew, func(events.Event) { count++ })
	testutil.Call(t, h.CreateIssueEvidence, reviewRequest("POST", issueID, "/evidence", evidenceBody(1, "a", "cccccccc-1111-4111-8111-111111111111"))).Want(500)
	if dbfx.Count(t, "SELECT count(*) FROM issue_evidence WHERE issue_id=$1", issueID) != 0 || count != 0 {
		t.Fatal("failed inbox write left evidence or published event")
	}
}

type reviewCommitFailureStarter struct{ txStarter }

func (s reviewCommitFailureStarter) Begin(ctx context.Context) (pgx.Tx, error) {
	tx, err := s.txStarter.Begin(ctx)
	if err != nil {
		return nil, err
	}
	return reviewCommitFailureTx{Tx: tx}, nil
}

type reviewCommitFailureTx struct{ pgx.Tx }

func (tx reviewCommitFailureTx) Commit(ctx context.Context) error {
	_ = tx.Tx.Rollback(ctx)
	return context.DeadlineExceeded
}

func TestIssueReviewInboxCommitFailurePublishesNothing(t *testing.T) {
	issueID := dbfx.Issue(t, "Commit rollback", testutil.Cols{"revision": 1})
	h := *testHandler
	h.Bus = events.New()
	h.TxStarter = reviewCommitFailureStarter{txStarter: h.TxStarter}
	count := 0
	h.Bus.Subscribe(protocol.EventInboxNew, func(events.Event) { count++ })
	testutil.Call(t, h.CreateIssueEvidence, reviewRequest("POST", issueID, "/evidence", evidenceBody(1, "a", "dddddddd-1111-4111-8111-111111111111"))).Want(500)
	if count != 0 || dbfx.Count(t, "SELECT count(*) FROM inbox_item WHERE issue_id=$1", issueID) != 0 {
		t.Fatal("commit failure published or retained inbox")
	}
}

func TestIssueReviewInboxDecisionCommitFailure(t *testing.T) {
	issueID := dbfx.Issue(t, "Decision commit rollback", testutil.Cols{"revision": 1})
	var evidence map[string]any
	testutil.Call(t, testHandler.CreateIssueEvidence, reviewRequest("POST", issueID, "/evidence", evidenceBody(1, "a", "aaaaaaaa-2222-4222-8222-222222222222"))).Want(201).JSON(&evidence)
	h := *testHandler
	h.Bus = events.New()
	h.TxStarter = reviewCommitFailureStarter{txStarter: h.TxStarter}
	count := 0
	h.Bus.Subscribe(protocol.EventInboxArchived, func(events.Event) { count++ })
	input := map[string]any{"evidence_id": evidence["id"], "issue_revision": 1, "version": "a", "conclusion": "confirmed", "reason": "Checked", "client_request_id": "bbbbbbbb-2222-4222-8222-222222222222"}
	testutil.Call(t, h.CreateIssueReviewDecision, reviewRequest("POST", issueID, "/review-decisions", input)).Want(500)
	if count != 0 || dbfx.Count(t, "SELECT count(*) FROM issue_review_decision WHERE issue_id=$1", issueID) != 0 || dbfx.Count(t, "SELECT count(*) FROM inbox_item WHERE issue_id=$1 AND archived=false", issueID) != 1 {
		t.Fatal("failed decision committed or archived its inbox")
	}
}

func TestIssueReviewInboxOutdatedRevision(t *testing.T) {
	issueID := dbfx.Issue(t, "Outdated review inbox", testutil.Cols{"revision": 1})
	var old map[string]any
	testutil.Call(t, testHandler.CreateIssueEvidence, reviewRequest("POST", issueID, "/evidence", evidenceBody(1, "a", "cccccccc-3333-4333-8333-333333333333"))).Want(201).JSON(&old)
	dbfx.Exec(t, "UPDATE issue SET revision=2 WHERE id=$1", issueID)
	next := evidenceBody(2, "b", "dddddddd-3333-4333-8333-333333333333")
	next["reference"] = "https://example.test/new-report"
	testutil.Call(t, testHandler.CreateIssueEvidence, reviewRequest("POST", issueID, "/evidence", next)).Want(201)
	if dbfx.Count(t, "SELECT count(*) FROM inbox_item WHERE issue_id=$1 AND details->>'evidence_id'=$2 AND archived=true", issueID, old["id"]) != 1 {
		t.Fatal("outdated revision remains actionable")
	}
}

func TestIssueReviewInboxSupersededEvidence(t *testing.T) {
	issueID := dbfx.Issue(t, "Superseded inbox", testutil.Cols{"revision": 1})
	var old map[string]any
	testutil.Call(t, testHandler.CreateIssueEvidence, reviewRequest("POST", issueID, "/evidence", evidenceBody(1, "a", "eeeeeeee-1111-4111-8111-111111111111"))).Want(201).JSON(&old)
	testutil.Call(t, testHandler.CreateIssueEvidence, reviewRequest("POST", issueID, "/evidence", evidenceBody(1, "b", "ffffffff-1111-4111-8111-111111111111"))).Want(201)
	if dbfx.Count(t, "SELECT count(*) FROM inbox_item WHERE issue_id=$1 AND archived=false AND type='review_requested'", issueID) != 1 {
		t.Fatal("superseded evidence remains actionable")
	}
	if dbfx.Count(t, "SELECT count(*) FROM inbox_item WHERE issue_id=$1 AND details->>'evidence_id'=$2 AND archived=true", issueID, old["id"]) != 1 {
		t.Fatal("old evidence inbox not archived")
	}
}
