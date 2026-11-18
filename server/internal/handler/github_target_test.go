package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"
	"time"

	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestGitHubTargetMirrorPreservesSourceOrdering(t *testing.T) {
	repo := fmt.Sprintf("target-%d", time.Now().UnixNano())
	payload := map[string]any{"action": "opened", "repository": map[string]any{"name": repo, "owner": map[string]any{"login": "acme"}}, "pull_request": map[string]any{"number": 1, "html_url": "https://github.com/acme/" + repo + "/pull/1", "title": "Target test", "state": "open", "created_at": "2026-11-17T00:00:00Z", "updated_at": "2026-11-17T01:00:00Z", "head": map[string]any{"ref": "feature", "sha": "head"}, "base": map[string]any{"ref": "main"}}}
	apply := func() {
		t.Helper()
		raw, err := json.Marshal(payload)
		if err != nil {
			t.Fatal(err)
		}
		var parsed ghPullRequestPayload
		if err := json.Unmarshal(raw, &parsed); err != nil {
			t.Fatal(err)
		}
		testHandler.mirrorPullRequestForWorkspace(context.Background(), parseUUID(testWorkspaceID), 1, &parsed, prLinkPolicy{})
	}
	apply()
	get := func() db.GithubPullRequest {
		t.Helper()
		pr, err := testHandler.Queries.GetGitHubPullRequest(context.Background(), db.GetGitHubPullRequestParams{WorkspaceID: parseUUID(testWorkspaceID), RepoOwner: "acme", RepoName: repo, PrNumber: 1})
		if err != nil {
			t.Fatal(err)
		}
		return pr
	}
	row := get()
	if row.BaseRef.String != "main" || row.Branch.String != "feature" {
		t.Fatal("target confused with source branch")
	}
	dbfx.Exec(t, "UPDATE github_pull_request SET snapshot_head_sha='head',snapshot_base_ref='main',snapshot_fetched_at=now(),api_mergeable='MERGEABLE' WHERE id=$1", row.ID)
	pr := payload["pull_request"].(map[string]any)
	payload["action"] = "labeled"
	apply()
	if current := get(); !current.SnapshotFetchedAt.Valid || current.SnapshotBaseRef != "main" {
		t.Fatal("metadata event discarded same-identity snapshot")
	}
	pr["base"] = map[string]any{"ref": "release"}
	pr["updated_at"] = "2026-11-17T02:00:00Z"
	apply()
	pr["base"] = map[string]any{"ref": "main"}
	pr["updated_at"] = "2026-11-17T01:00:00Z"
	apply()
	row = get()
	if row.BaseRef.String != "release" {
		t.Fatal("old event rolled back target branch")
	}
	if row.SnapshotFetchedAt.Valid || row.SnapshotHeadSha != "" || row.SnapshotBaseRef != "" {
		t.Fatal("same-head retarget retained old snapshot identity")
	}
	pr["updated_at"] = "2026-11-17T03:00:00Z"
	apply()
	if get().SnapshotFetchedAt.Valid {
		t.Fatal("returning to original target resurrected old snapshot")
	}
	row = get()
	response := githubPullRequestToResponse(row, false)
	if response.BaseRef == nil || *response.BaseRef != "main" {
		t.Fatal("target missing from response")
	}
}
