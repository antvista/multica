package handler

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"fmt"
	"github.com/jackc/pgx/v5"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/testutil"
)

func reviewRequest(method, issueID, suffix string, body any) *http.Request {
	return withURLParam(newRequest(method, "/api/issues/"+issueID+suffix, body), "id", issueID)
}

func evidenceBody(revision int64, version, requestID string) map[string]any {
	return map[string]any{"issue_revision": revision, "kind": "test_report", "source": "ci", "reference": "https://example.test/report", "version": version, "collected_at": "2026-11-11T00:00:00Z", "reviewer_id": testUserID, "client_request_id": requestID}
}

func TestIssueReviewRoundTripAndIdempotency(t *testing.T) {
	issueID := dbfx.Issue(t, "Evidence round trip", testutil.Cols{"revision": 7})
	body := evidenceBody(7, "commit-a", "11111111-1111-4111-8111-111111111111")
	var evidence map[string]any
	testutil.Call(t, testHandler.CreateIssueEvidence, reviewRequest("POST", issueID, "/evidence", body)).Want(201).JSON(&evidence)
	var replay map[string]any
	testutil.Call(t, testHandler.CreateIssueEvidence, reviewRequest("POST", issueID, "/evidence", body)).Want(200).JSON(&replay)
	if evidence["id"] != replay["id"] {
		t.Fatal("retry created different evidence")
	}
	if _, exposed := evidence["request_payload"]; exposed {
		t.Fatal("internal payload exposed")
	}
	body["version"] = "commit-b"
	testutil.Call(t, testHandler.CreateIssueEvidence, reviewRequest("POST", issueID, "/evidence", body)).Want(409)
	decision := map[string]any{"evidence_id": evidence["id"], "issue_revision": 7, "version": "commit-a", "conclusion": "confirmed", "reason": "Tests verified", "client_request_id": "22222222-2222-4222-8222-222222222222"}
	var created map[string]any
	testutil.Call(t, testHandler.CreateIssueReviewDecision, reviewRequest("POST", issueID, "/review-decisions", decision)).Want(201).JSON(&created)
	var repeated map[string]any
	testutil.Call(t, testHandler.CreateIssueReviewDecision, reviewRequest("POST", issueID, "/review-decisions", decision)).Want(200).JSON(&repeated)
	if created["id"] != repeated["id"] {
		t.Fatal("retry created different decision")
	}
	decision["client_request_id"] = "33333333-3333-4333-8333-333333333333"
	testutil.Call(t, testHandler.CreateIssueReviewDecision, reviewRequest("POST", issueID, "/review-decisions", decision)).Want(409)
	var list struct {
		Evidence  []map[string]any `json:"evidence"`
		Decisions []map[string]any `json:"decisions"`
	}
	testutil.Call(t, testHandler.ListIssueEvidence, reviewRequest("GET", issueID, "/evidence", nil)).Want(200).JSON(&list)
	testutil.Call(t, testHandler.ListIssueReviewDecisions, reviewRequest("GET", issueID, "/review-decisions", nil)).Want(200).JSON(&list)
	if len(list.Evidence) != 1 || len(list.Decisions) != 1 {
		t.Fatalf("unexpected lists: %+v", list)
	}
}

type reviewFailureStarter struct {
	txStarter
	match string
}

func (s reviewFailureStarter) Begin(ctx context.Context) (pgx.Tx, error) {
	tx, err := s.txStarter.Begin(ctx)
	if err != nil {
		return nil, err
	}
	return reviewFailureTx{Tx: tx, match: s.match}, nil
}

type reviewFailureTx struct {
	pgx.Tx
	match string
}

func (tx reviewFailureTx) QueryRow(ctx context.Context, sql string, args ...any) pgx.Row {
	if strings.Contains(sql, tx.match) {
		return reviewFailureRow{}
	}
	return tx.Tx.QueryRow(ctx, sql, args...)
}

type reviewFailureRow struct{}

func (reviewFailureRow) Scan(...any) error { return errors.New("injected database failure") }

func TestIssueReviewDatabaseFailure(t *testing.T) {
	issueID := dbfx.Issue(t, "Database failure", testutil.Cols{"revision": 1})
	for _, match := range []string{"LockIssueForReview", "GetMemberByUserAndWorkspace"} {
		t.Run(match, func(t *testing.T) {
			h := *testHandler
			h.TxStarter = reviewFailureStarter{txStarter: h.TxStarter, match: match}
			testutil.Call(t, h.CreateIssueEvidence, reviewRequest("POST", issueID, "/evidence", evidenceBody(1, "a", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"))).Want(500)
		})
	}
}

func TestIssueReviewStaleRevisionAndCrossIssue(t *testing.T) {
	issueID := dbfx.Issue(t, "Stale review", testutil.Cols{"revision": 1})
	var evidence map[string]any
	testutil.Call(t, testHandler.CreateIssueEvidence, reviewRequest("POST", issueID, "/evidence", evidenceBody(1, "a", "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"))).Want(201).JSON(&evidence)
	decision := map[string]any{"evidence_id": evidence["id"], "issue_revision": 1, "version": "a", "conclusion": "confirmed", "reason": "Checked", "client_request_id": "cccccccc-cccc-4ccc-8ccc-cccccccccccc"}
	other := dbfx.Issue(t, "Other issue", testutil.Cols{"revision": 1})
	testutil.Call(t, testHandler.CreateIssueReviewDecision, reviewRequest("POST", other, "/review-decisions", decision)).Want(404)
	dbfx.Exec(t, "UPDATE issue SET revision=2 WHERE id=$1", issueID)
	testutil.Call(t, testHandler.CreateIssueReviewDecision, reviewRequest("POST", issueID, "/review-decisions", decision)).Want(409)
	h := *testHandler
	h.TxStarter = reviewFailureStarter{txStarter: h.TxStarter, match: "GetIssueEvidence :one"}
	testutil.Call(t, h.CreateIssueReviewDecision, reviewRequest("POST", issueID, "/review-decisions", decision)).Want(500)
	req := reviewRequest("POST", issueID, "/review-decisions", decision)
	req.Header.Set("X-Actor-Source", "cloud_pat")
	testutil.Call(t, testHandler.CreateIssueReviewDecision, req).Want(403)
}

func TestIssueReviewValidation(t *testing.T) {
	issueID := dbfx.Issue(t, "Validation")
	for _, body := range []json.RawMessage{json.RawMessage(`null`), json.RawMessage(`{"extra":true}`), json.RawMessage(`{} {}`)} {
		testutil.Call(t, testHandler.CreateIssueEvidence, reviewRequest("POST", issueID, "/evidence", body)).Want(400)
	}
	body := evidenceBody(0, "a", "not-a-uuid")
	testutil.Call(t, testHandler.CreateIssueEvidence, reviewRequest("POST", issueID, "/evidence", body)).Want(400)
	var list struct {
		Evidence []map[string]any `json:"evidence"`
	}
	testutil.Call(t, testHandler.ListIssueEvidence, reviewRequest("GET", issueID, "/evidence", nil)).Want(200).JSON(&list)
	if list.Evidence == nil || len(list.Evidence) != 0 {
		t.Fatalf("empty evidence must be [], got %+v", list)
	}
}

func TestIssueReviewConcurrentRetry(t *testing.T) {
	issueID := dbfx.Issue(t, "Concurrent evidence", testutil.Cols{"revision": 1})
	body := evidenceBody(1, "a", "88888888-8888-4888-8888-888888888888")
	results := make(chan *httptest.ResponseRecorder, 4)
	var wg sync.WaitGroup
	for range 4 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			w := httptest.NewRecorder()
			testHandler.CreateIssueEvidence(w, reviewRequest("POST", issueID, "/evidence", body))
			results <- w
		}()
	}
	wg.Wait()
	close(results)
	created := 0
	id := ""
	for w := range results {
		if w.Code != 200 && w.Code != 201 {
			t.Fatalf("unexpected response %d: %s", w.Code, w.Body.String())
		}
		if w.Code == 201 {
			created++
		}
		var out struct {
			ID string `json:"id"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		if id == "" {
			id = out.ID
		}
		if out.ID != id {
			t.Fatal("concurrent requests created different evidence")
		}
	}
	if created != 1 {
		t.Fatalf("created %d evidence rows", created)
	}
}

func TestIssueReviewRevisionPayloadPrecision(t *testing.T) {
	const revision int64 = 9007199254740992
	issueID := dbfx.Issue(t, "Large revision", testutil.Cols{"revision": revision})
	body := evidenceBody(revision, "a", "99999999-9999-4999-8999-999999999999")
	testutil.Call(t, testHandler.CreateIssueEvidence, reviewRequest("POST", issueID, "/evidence", body)).Want(201)
	body["issue_revision"] = revision + 1
	testutil.Call(t, testHandler.CreateIssueEvidence, reviewRequest("POST", issueID, "/evidence", body)).Want(409)
}

func TestIssueReviewPermissionsAndVersions(t *testing.T) {
	issueID := dbfx.Issue(t, "Review access", testutil.Cols{"revision": 3})
	body := evidenceBody(3, "a", "44444444-4444-4444-8444-444444444444")
	outsider := dbfx.User(t, "Outsider", fmt.Sprintf("review-%d@example.test", time.Now().UnixNano()))
	req := reviewRequest("POST", issueID, "/evidence", body)
	req.Header.Set("X-User-ID", outsider)
	testutil.Call(t, testHandler.CreateIssueEvidence, req).Want(404)
	req = reviewRequest("GET", issueID, "/evidence", nil)
	req.Header.Set("X-Workspace-ID", "55555555-5555-4555-8555-555555555555")
	testutil.Call(t, testHandler.ListIssueEvidence, req).Want(404)
	body["reviewer_id"] = outsider
	testutil.Call(t, testHandler.CreateIssueEvidence, reviewRequest("POST", issueID, "/evidence", body)).Want(400)
	body["reviewer_id"] = testUserID
	body["issue_revision"] = 2
	testutil.Call(t, testHandler.CreateIssueEvidence, reviewRequest("POST", issueID, "/evidence", body)).Want(409)
	body["issue_revision"] = 3
	var evidence map[string]any
	testutil.Call(t, testHandler.CreateIssueEvidence, reviewRequest("POST", issueID, "/evidence", body)).Want(201).JSON(&evidence)
	decision := map[string]any{"evidence_id": evidence["id"], "issue_revision": 3, "version": "a", "conclusion": "confirmed", "reason": "Verified", "client_request_id": "66666666-6666-4666-8666-666666666666"}
	req = reviewRequest("POST", issueID, "/review-decisions", decision)
	req.Header.Set("X-Actor-Source", "task_token")
	testutil.Call(t, testHandler.CreateIssueReviewDecision, req).Want(403)
	member := dbfx.User(t, "Other reviewer", fmt.Sprintf("reviewer-%d@example.test", time.Now().UnixNano()))
	dbfx.Member(t, testWorkspaceID, member, "member")
	req = reviewRequest("POST", issueID, "/review-decisions", decision)
	req.Header.Set("X-User-ID", member)
	testutil.Call(t, testHandler.CreateIssueReviewDecision, req).Want(403)
	decision["version"] = "wrong"
	testutil.Call(t, testHandler.CreateIssueReviewDecision, reviewRequest("POST", issueID, "/review-decisions", decision)).Want(409)
	decision["version"] = "a"
	newer := evidenceBody(3, "b", "77777777-7777-4777-8777-777777777777")
	testutil.Call(t, testHandler.CreateIssueEvidence, reviewRequest("POST", issueID, "/evidence", newer)).Want(201)
	testutil.Call(t, testHandler.CreateIssueReviewDecision, reviewRequest("POST", issueID, "/review-decisions", decision)).Want(409)
}
