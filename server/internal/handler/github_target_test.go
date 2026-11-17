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
	pr := payload["pull_request"].(map[string]any)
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
	response := githubPullRequestToResponse(row, false)
	if response.BaseRef == nil || *response.BaseRef != "release" {
		t.Fatal("target missing from response")
	}
}
