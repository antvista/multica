package main

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/cli"
)

const gitLabTestPR = "22222222-2222-2222-2222-222222222222"
const gitLabTestAgent = "33333333-3333-3333-3333-333333333333"

func gitLabCLITestServer(t *testing.T, handler http.HandlerFunc) {
	t.Helper()
	srv := httptest.NewServer(handler)
	t.Cleanup(srv.Close)
	t.Setenv("MULTICA_SERVER_URL", srv.URL)
	t.Setenv("MULTICA_WORKSPACE_ID", "ws-1")
	t.Setenv("MULTICA_TOKEN", "mat_test-gitlab")
	t.Setenv("MULTICA_AGENT_ID", "")
	t.Setenv("MULTICA_TASK_ID", "")
	t.Setenv("MULTICA_DAEMON_PORT", "")
}

func runGitLabCLI(t *testing.T, args ...string) (string, error) {
	t.Helper()
	cmd := newIssueGitLabCmd()
	cmd.SilenceErrors = true
	cmd.SilenceUsage = true
	cmd.SetArgs(args)
	return captureStdout(t, cmd.Execute)
}

func TestGitLabCLIRequests(t *testing.T) {
	sha := strings.Repeat("a", 40)
	base := "/api/issues/" + testIssueUUID + "/gitlab/merge-requests/" + gitLabTestPR
	cases := []struct {
		name, method, path string
		args               []string
		body               map[string]any
	}{
		{"link", http.MethodPost, "/api/issues/" + testIssueUUID + "/gitlab/merge-request", []string{"link", testIssueUUID, "--url", "https://gitlab.example.com/group/sub/repo/-/merge_requests/1"}, map[string]any{"url": "https://gitlab.example.com/group/sub/repo/-/merge_requests/1"}},
		{"get", http.MethodGet, base, []string{"get", testIssueUUID, gitLabTestPR}, nil},
		{"merge-defaults", http.MethodPost, base + "/merge", []string{"merge", testIssueUUID, gitLabTestPR, "--sha", sha, "--yes"}, map[string]any{"sha": sha, "squash": false, "remove_source_branch": false}},
		{"merge-options", http.MethodPost, base + "/merge", []string{"merge", testIssueUUID, gitLabTestPR, "--sha", sha, "--squash", "--remove-source-branch", "--yes"}, map[string]any{"sha": sha, "squash": true, "remove_source_branch": true}},
		{"authorize", http.MethodPost, base + "/authorization", []string{"authorize", testIssueUUID, gitLabTestPR, "--sha", sha, "--agent-id", gitLabTestAgent, "--yes"}, map[string]any{"sha": sha, "agent_id": gitLabTestAgent, "squash": false, "remove_source_branch": false}},
		{"revoke", http.MethodDelete, base + "/authorization", []string{"revoke", testIssueUUID, gitLabTestPR, "--yes"}, nil},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			calls := 0
			gitLabCLITestServer(t, func(w http.ResponseWriter, r *http.Request) {
				calls++
				if r.Method != tc.method || r.URL.Path != tc.path {
					t.Errorf("request = %s %s, want %s %s", r.Method, r.URL.Path, tc.method, tc.path)
				}
				if r.Header.Get("Authorization") != "Bearer mat_test-gitlab" || r.Header.Get("X-Workspace-ID") != "ws-1" {
					t.Errorf("request lost Multica credentials or workspace")
				}
				if r.Header.Get("PRIVATE-TOKEN") != "" {
					t.Error("CLI must never send a GitLab access token")
				}
				if tc.body != nil {
					var got map[string]any
					if err := json.NewDecoder(r.Body).Decode(&got); err != nil {
						t.Fatal(err)
					}
					for key, value := range tc.body {
						if got[key] != value {
							t.Errorf("body[%s] = %v, want %v", key, got[key], value)
						}
					}
				}
				if tc.method == http.MethodDelete {
					w.WriteHeader(http.StatusNoContent)
					return
				}
				_ = json.NewEncoder(w).Encode(map[string]any{"state": "merged", "sha": sha, "pull_request_id": gitLabTestPR})
			})
			out, err := runGitLabCLI(t, tc.args...)
			if err != nil {
				t.Fatal(err)
			}
			if calls != 1 || !json.Valid([]byte(out)) {
				t.Fatalf("calls=%d output=%q", calls, out)
			}
		})
	}
}

func TestGitLabCLIRejectsInvalidInputBeforeRequests(t *testing.T) {
	sha := strings.Repeat("a", 40)
	cases := [][]string{
		{"merge", testIssueUUID, gitLabTestPR, "--sha", sha},
		{"merge", testIssueUUID, gitLabTestPR, "--sha", "short", "--yes"},
		{"merge", testIssueUUID, "1", "--sha", sha, "--yes"},
		{"authorize", testIssueUUID, gitLabTestPR, "--sha", sha, "--agent-id", "agent-name", "--yes"},
		{"revoke", testIssueUUID, gitLabTestPR},
		{"link", testIssueUUID, "--url", "https://token@gitlab.example.com/repo/-/merge_requests/1"},
		{"link", testIssueUUID, "--url", "file:///tmp/repo"},
		{"get", testIssueUUID, gitLabTestPR, "--output", "yaml"},
	}
	gitLabCLITestServer(t, func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("invalid input made request %s", r.URL.Path)
		w.WriteHeader(http.StatusInternalServerError)
	})
	for _, args := range cases {
		_, err := runGitLabCLI(t, args...)
		if err == nil {
			t.Errorf("expected rejection for %v", args)
		}
	}
}

func TestGitLabCLIMergeRequiresConfirmedResult(t *testing.T) {
	for _, state := range []string{"opened", "", "locked"} {
		t.Run(state, func(t *testing.T) {
			gitLabCLITestServer(t, func(w http.ResponseWriter, _ *http.Request) {
				_ = json.NewEncoder(w).Encode(map[string]any{"state": state})
			})
			out, err := runGitLabCLI(t, "merge", testIssueUUID, gitLabTestPR, "--sha", strings.Repeat("a", 40), "--yes")
			if err == nil || out != "" {
				t.Fatalf("unconfirmed merge must fail without success output: %q, %v", out, err)
			}
		})
	}
}

func TestGitLabCLIResolvesIssueIdentifier(t *testing.T) {
	var paths []string
	gitLabCLITestServer(t, func(w http.ResponseWriter, r *http.Request) {
		paths = append(paths, r.URL.Path)
		if r.URL.Path == "/api/issues/MUL-1" {
			_ = json.NewEncoder(w).Encode(map[string]any{"id": testIssueUUID, "identifier": "MUL-1"})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"state": "open", "pull_request_id": gitLabTestPR})
	})
	out, err := runGitLabCLI(t, "get", "MUL-1", gitLabTestPR)
	if err != nil || !json.Valid([]byte(out)) {
		t.Fatalf("resolve and read: %q, %v", out, err)
	}
	want := "/api/issues/" + testIssueUUID + "/gitlab/merge-requests/" + gitLabTestPR
	if len(paths) != 2 || paths[0] != "/api/issues/MUL-1" || paths[1] != want {
		t.Fatalf("resolved request paths = %v", paths)
	}
}

func TestGitLabCLIPersistentPermissionMerge(t *testing.T) {
	calls := 0
	sha := strings.Repeat("a", 40)
	gitLabCLITestServer(t, func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.Method != http.MethodPost || !strings.HasSuffix(r.URL.Path, "/merge") {
			t.Errorf("persistent permission merge must not request a one-MR authorization: %s %s", r.Method, r.URL.Path)
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"state": "merged", "sha": sha, "pull_request_id": gitLabTestPR, "authorization_source": "agent",
		})
	})
	out, err := runGitLabCLI(t, "merge", testIssueUUID, gitLabTestPR, "--sha", sha, "--yes")
	if err != nil || calls != 1 {
		t.Fatalf("persistent merge: calls=%d error=%v", calls, err)
	}
	var result map[string]any
	if err := json.Unmarshal([]byte(out), &result); err != nil || result["authorization_source"] != "agent" {
		t.Fatalf("persistent authorization result: %q, %v", out, err)
	}
}

func TestGitLabCLIPropagatesAuthorizationFailure(t *testing.T) {
	gitLabCLITestServer(t, func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusForbidden)
		_, _ = w.Write([]byte(`{"error":"merge authorization required"}`))
	})
	out, err := runGitLabCLI(t, "merge", testIssueUUID, gitLabTestPR, "--sha", strings.Repeat("a", 40), "--yes")
	var failure *cli.HTTPError
	if !errors.As(err, &failure) || failure.StatusCode != http.StatusForbidden || out != "" {
		t.Fatalf("must preserve denied merge, not claim success: %q, %v", out, err)
	}
}
