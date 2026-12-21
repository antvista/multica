package handler

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/testutil"
)

func linkedEvidencePR(t *testing.T, issueID, workspaceID, head string) (string, string) {
	t.Helper()
	repo := fmt.Sprintf("review-%d", time.Now().UnixNano())
	reference := "https://github.com/acme/" + repo + "/pull/1"
	prID := dbfx.Insert(t, "github_pull_request", testutil.Cols{
		"workspace_id": workspaceID, "installation_id": 1, "repo_owner": "acme", "repo_name": repo,
		"pr_number": 1, "title": "Review PR", "state": "open", "html_url": reference,
		"pr_created_at": time.Now(), "pr_updated_at": time.Now(), "head_sha": head, "base_ref": "main",
	})
	dbfx.Exec(t, "INSERT INTO issue_pull_request (issue_id,pull_request_id) VALUES ($1,$2)", issueID, prID)
	return prID, reference
}

func TestIssueReviewPRTargetRequired(t *testing.T) {
	issueID := dbfx.Issue(t, "Missing PR target", testutil.Cols{"revision": 1})
	_, reference := linkedEvidencePR(t, issueID, testWorkspaceID, strings.Repeat("a", 40))
	body := evidenceBody(1, strings.Repeat("a", 40), "aaaaaaaa-5555-4555-8555-555555555555")
	body["kind"] = "pull_request"
	body["source"] = "github"
	body["reference"] = reference
	testutil.Call(t, testHandler.CreateIssueEvidence, reviewRequest("POST", issueID, "/evidence", body)).Want(400)
}

func TestIssueReviewPRRetarget(t *testing.T) {
	issueID := dbfx.Issue(t, "Retarget PR", testutil.Cols{"revision": 1})
	head := strings.Repeat("a", 40)
	prID, reference := linkedEvidencePR(t, issueID, testWorkspaceID, head)
	body := evidenceBody(1, head, "bbbbbbbb-5555-4555-8555-555555555555")
	body["kind"] = "pull_request"
	body["source"] = "github"
	body["reference"] = reference
	body["target_branch"] = "main"
	var evidence map[string]any
	testutil.Call(t, testHandler.CreateIssueEvidence, reviewRequest("POST", issueID, "/evidence", body)).Want(201).JSON(&evidence)
	if evidence["target_branch"] != "main" {
		t.Fatal("target binding not returned")
	}
	dbfx.Exec(t, "UPDATE github_pull_request SET base_ref='release' WHERE id=$1", prID)
	decision := map[string]any{"evidence_id": evidence["id"], "issue_revision": 1, "version": head, "conclusion": "confirmed", "reason": "Checked", "client_request_id": "cccccccc-5555-4555-8555-555555555555"}
	testutil.Call(t, testHandler.CreateIssueReviewDecision, reviewRequest("POST", issueID, "/review-decisions", decision)).Want(409)
	testutil.Call(t, testHandler.CreateIssueEvidence, reviewRequest("POST", issueID, "/evidence", body)).Want(200)
	body["client_request_id"] = "dddddddd-5555-4555-8555-555555555555"
	testutil.Call(t, testHandler.CreateIssueEvidence, reviewRequest("POST", issueID, "/evidence", body)).Want(409)
	body["target_branch"] = "release"
	testutil.Call(t, testHandler.CreateIssueEvidence, reviewRequest("POST", issueID, "/evidence", body)).Want(201)
	dbfx.Exec(t, "UPDATE issue_evidence SET target_branch=NULL WHERE id=$1", evidence["id"])
	testutil.Call(t, testHandler.CreateIssueReviewDecision, reviewRequest("POST", issueID, "/review-decisions", decision)).Want(400)
}

func TestIssueReviewPRCurrentHead(t *testing.T) {
	issueID := dbfx.Issue(t, "PR head evidence", testutil.Cols{"revision": 1})
	head := strings.Repeat("a", 40)
	prID, reference := linkedEvidencePR(t, issueID, testWorkspaceID, head)
	body := evidenceBody(1, head, "aaaaaaaa-4444-4444-8444-444444444444")
	body["kind"] = "pull_request"
	body["target_branch"] = "main"
	body["source"] = "github"
	body["reference"] = reference
	var evidence map[string]any
	testutil.Call(t, testHandler.CreateIssueEvidence, reviewRequest("POST", issueID, "/evidence", body)).Want(201).JSON(&evidence)
	dbfx.Exec(t, "UPDATE github_pull_request SET head_sha=$1 WHERE id=$2", strings.Repeat("b", 40), prID)
	decision := map[string]any{"evidence_id": evidence["id"], "issue_revision": 1, "version": head, "conclusion": "confirmed", "reason": "Reviewed commit", "client_request_id": "bbbbbbbb-4444-4444-8444-444444444444"}
	testutil.Call(t, testHandler.CreateIssueReviewDecision, reviewRequest("POST", issueID, "/review-decisions", decision)).Want(409)
	body["client_request_id"] = "cccccccc-4444-4444-8444-444444444444"
	testutil.Call(t, testHandler.CreateIssueEvidence, reviewRequest("POST", issueID, "/evidence", body)).Want(409)
	body["client_request_id"] = "aaaaaaaa-4444-4444-8444-444444444444"
	testutil.Call(t, testHandler.CreateIssueEvidence, reviewRequest("POST", issueID, "/evidence", body)).Want(200)
}

func TestIssueReviewPRRejectsUnlinkedAndCrossWorkspace(t *testing.T) {
	issueID := dbfx.Issue(t, "PR identity", testutil.Cols{"revision": 1})
	otherIssue := dbfx.Issue(t, "Other PR owner")
	head := strings.Repeat("a", 40)
	_, reference := linkedEvidencePR(t, otherIssue, testWorkspaceID, head)
	body := evidenceBody(1, head, "dddddddd-4444-4444-8444-444444444444")
	body["kind"] = "pull_request"
	body["target_branch"] = "main"
	body["source"] = "github"
	body["reference"] = reference
	testutil.Call(t, testHandler.CreateIssueEvidence, reviewRequest("POST", issueID, "/evidence", body)).Want(400)
	workspace := dbfx.Workspace(t, "Other workspace", fmt.Sprintf("review-pr-%d", time.Now().UnixNano()))
	_, reference = linkedEvidencePR(t, issueID, workspace, head)
	body["reference"] = reference
	testutil.Call(t, testHandler.CreateIssueEvidence, reviewRequest("POST", issueID, "/evidence", body)).Want(400)
	body["source"] = "unsupported-provider"
	testutil.Call(t, testHandler.CreateIssueEvidence, reviewRequest("POST", issueID, "/evidence", body)).Want(400)
}

func TestIssueReviewPRClosedOrMissingHead(t *testing.T) {
	issueID := dbfx.Issue(t, "PR availability", testutil.Cols{"revision": 1})
	prID, reference := linkedEvidencePR(t, issueID, testWorkspaceID, "")
	body := evidenceBody(1, strings.Repeat("a", 40), "eeeeeeee-4444-4444-8444-444444444444")
	body["kind"] = "pull_request"
	body["target_branch"] = "main"
	body["source"] = "github"
	body["reference"] = reference
	testutil.Call(t, testHandler.CreateIssueEvidence, reviewRequest("POST", issueID, "/evidence", body)).Want(409)
	dbfx.Exec(t, "UPDATE github_pull_request SET head_sha=$1,state='closed' WHERE id=$2", body["version"], prID)
	testutil.Call(t, testHandler.CreateIssueEvidence, reviewRequest("POST", issueID, "/evidence", body)).Want(409)
}
