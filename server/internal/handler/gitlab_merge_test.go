package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/integrations/vcs"
	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestParseGitLabMergeRequestURL(t *testing.T) {
	for _, tc := range []struct {
		name, base, raw, project string
		iid                      int32
		valid                    bool
	}{
		{"nested groups", "https://git.test", "https://git.test/group/subgroup/repo/-/merge_requests/42", "group/subgroup/repo", 42, true},
		{"instance path", "https://git.test/gitlab", "https://git.test/gitlab/group/repo/-/merge_requests/7/", "group/repo", 7, true},
		{"different host", "https://git.test", "https://evil.test/group/repo/-/merge_requests/7", "", 0, false},
		{"different scheme", "https://git.test", "http://git.test/group/repo/-/merge_requests/7", "", 0, false},
		{"path boundary", "https://git.test/gitlab", "https://git.test/gitlab-other/group/repo/-/merge_requests/7", "", 0, false},
		{"userinfo", "https://git.test", "https://user@git.test/group/repo/-/merge_requests/7", "", 0, false},
		{"encoded traversal", "https://git.test", "https://git.test/group/%2e%2e/repo/-/merge_requests/7", "", 0, false},
		{"traversal", "https://git.test", "https://git.test/group/../repo/-/merge_requests/7", "", 0, false},
		{"query", "https://git.test", "https://git.test/group/repo/-/merge_requests/7?redirect=evil", "", 0, false},
		{"fragment", "https://git.test", "https://git.test/group/repo/-/merge_requests/7#token", "", 0, false},
		{"zero", "https://git.test", "https://git.test/group/repo/-/merge_requests/0", "", 0, false},
		{"overflow", "https://git.test", "https://git.test/group/repo/-/merge_requests/2147483648", "", 0, false},
		{"extra suffix", "https://git.test", "https://git.test/group/repo/-/merge_requests/7/merge", "", 0, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			project, iid, valid := parseGitLabMergeRequestURL(tc.base, tc.raw)
			if valid != tc.valid || project != tc.project || iid != tc.iid {
				t.Fatalf("got (%q,%d,%t), want (%q,%d,%t)", project, iid, valid, tc.project, tc.iid, tc.valid)
			}
		})
	}
}

func TestGitLabMergeable(t *testing.T) {
	base := vcs.GitLabMergeRequest{State: "opened", SHA: "head", DetailedMergeStatus: "mergeable", BlockingDiscussionsResolved: true}
	for _, tc := range []struct {
		name string
		edit func(*vcs.GitLabMergeRequest)
		want bool
	}{
		{"ready no pipeline", func(*vcs.GitLabMergeRequest) {}, true},
		{"closed", func(m *vcs.GitLabMergeRequest) { m.State = "closed" }, false},
		{"merged", func(m *vcs.GitLabMergeRequest) { m.State = "merged" }, false},
		{"draft", func(m *vcs.GitLabMergeRequest) { m.Draft = true }, false},
		{"conflict", func(m *vcs.GitLabMergeRequest) { m.HasConflicts = true }, false},
		{"discussion", func(m *vcs.GitLabMergeRequest) { m.BlockingDiscussionsResolved = false }, false},
		{"approval", func(m *vcs.GitLabMergeRequest) { m.DetailedMergeStatus = "not_approved" }, false},
		{"pipeline blocked", func(m *vcs.GitLabMergeRequest) { m.DetailedMergeStatus = "ci_must_pass" }, false},
		{"checking", func(m *vcs.GitLabMergeRequest) { m.DetailedMergeStatus = "checking" }, false},
		{"success", func(m *vcs.GitLabMergeRequest) { m.HeadPipeline = &vcs.GitLabPipeline{Status: "success", SHA: "head"} }, true},
		{"failed", func(m *vcs.GitLabMergeRequest) { m.HeadPipeline = &vcs.GitLabPipeline{Status: "failed", SHA: "head"} }, false},
		{"running", func(m *vcs.GitLabMergeRequest) { m.HeadPipeline = &vcs.GitLabPipeline{Status: "running", SHA: "head"} }, false},
		{"merge-results pipeline", func(m *vcs.GitLabMergeRequest) {
			m.HeadPipeline = &vcs.GitLabPipeline{Status: "success", SHA: "synthetic-merge"}
		}, true},
		{"old pipeline still blocked", func(m *vcs.GitLabMergeRequest) {
			m.HeadPipeline = &vcs.GitLabPipeline{Status: "success", SHA: "old"}
			m.DetailedMergeStatus = "ci_must_pass"
		}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			mr := base
			tc.edit(&mr)
			if got := gitLabMergeable(mr); got != tc.want {
				t.Fatalf("mergeable=%t want %t", got, tc.want)
			}
		})
	}
}

func TestGitLabMirrorState(t *testing.T) {
	for _, tc := range []struct {
		state string
		draft bool
		want  string
	}{
		{"opened", false, "open"}, {"opened", true, "draft"},
		{"locked", false, "open"}, {"locked", true, "draft"},
		{"merged", true, "merged"}, {"closed", true, "closed"},
	} {
		if got := gitLabMirrorState(vcs.GitLabMergeRequest{State: tc.state, Draft: tc.draft}); got != tc.want {
			t.Errorf("state=%s draft=%t: got %s want %s", tc.state, tc.draft, got, tc.want)
		}
	}
}

func TestVCSManagementRejectsMachineCredentials(t *testing.T) {
	h := &Handler{}
	for name, endpoint := range map[string]http.HandlerFunc{
		"connect": h.ConnectVCS, "disconnect": h.DeleteVCSConnection,
		"rotate": h.RotateVCSConnectionWebhook,
	} {
		for _, source := range []string{"task_token", "cloud_pat"} {
			t.Run(name+"/"+source, func(t *testing.T) {
				req := httptest.NewRequest(http.MethodPost, "/", nil)
				req.Header.Set("X-Actor-Source", source)
				testutil.Call(t, endpoint, req).Want(http.StatusForbidden)
			})
		}
	}
}

func TestGitLabGrantValidity(t *testing.T) {
	now := time.Now()
	base := db.VcsMergeAuthorization{HeadSha: "head", TargetBranch: "main", ExpiresAt: pgtype.Timestamptz{Time: now.Add(time.Hour), Valid: true}}
	for _, tc := range []struct {
		name string
		edit func(*db.VcsMergeAuthorization)
		sha  string
		want bool
	}{
		{"valid", func(*db.VcsMergeAuthorization) {}, "head", true},
		{"sha changed", func(*db.VcsMergeAuthorization) {}, "new", false},
		{"target changed", func(g *db.VcsMergeAuthorization) { g.TargetBranch = "other" }, "head", false},
		{"expired", func(g *db.VcsMergeAuthorization) { g.ExpiresAt.Time = now }, "head", false},
		{"consumed", func(g *db.VcsMergeAuthorization) { g.ConsumedAt.Valid = true }, "head", false},
		{"no expiry", func(g *db.VcsMergeAuthorization) { g.ExpiresAt.Valid = false }, "head", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			g := base
			tc.edit(&g)
			if got := validGitLabGrant(g, tc.sha, "main", now); got != tc.want {
				t.Fatalf("valid=%t want %t", got, tc.want)
			}
		})
	}
}

type gitLabHandlerFixture struct {
	t                           *testing.T
	server                      *httptest.Server
	issueID, connectionID, prID string
	mu                          sync.Mutex
	mr                          vcs.GitLabMergeRequest
	calls, mergeCalls           int
	mergeError                  int
}

func newGitLabHandlerFixture(t *testing.T) *gitLabHandlerFixture {
	t.Helper()
	box := withVCSBox(t)
	f := &gitLabHandlerFixture{t: t, mr: vcs.GitLabMergeRequest{IID: 17, ProjectID: 123, Title: "GitLab MR", State: "opened", SourceBranch: "feature", TargetBranch: "main", SHA: strings.Repeat("a", 40), DetailedMergeStatus: "mergeable", BlockingDiscussionsResolved: true, CreatedAt: time.Now().UTC().Format(time.RFC3339), UpdatedAt: time.Now().UTC().Format(time.RFC3339)}}
	f.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		f.calls++
		if r.Header.Get("PRIVATE-TOKEN") != "tok" {
			t.Errorf("credential header=%q", r.Header.Get("PRIVATE-TOKEN"))
			http.Error(w, "bad token", 401)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/gitlab/api/v4/user" {
			json.NewEncoder(w).Encode(map[string]any{"username": "tester"})
			return
		}
		if !strings.Contains(r.URL.Path, "/api/v4/projects/group/subgroup/repo/merge_requests/17") {
			t.Errorf("unexpected API path %s", r.URL.Path)
			http.NotFound(w, r)
			return
		}
		if r.Method == http.MethodPut {
			f.mergeCalls++
			var opts vcs.GitLabMergeOptions
			if json.NewDecoder(r.Body).Decode(&opts) != nil || opts.SHA != f.mr.SHA {
				t.Errorf("merge SHA not forwarded")
			}
			if f.mergeError != 0 {
				http.Error(w, "secret upstream message tok", f.mergeError)
				return
			}
			f.mr.State = "merged"
			f.mr.MergeCommitSHA = strings.Repeat("b", 40)
			f.mr.MergedAt = time.Now().UTC().Format(time.RFC3339)
		}
		json.NewEncoder(w).Encode(f.mr)
	}))
	t.Cleanup(f.server.Close)
	f.mr.WebURL = f.server.URL + "/gitlab/group/subgroup/repo/-/merge_requests/17"
	f.connectionID = seedVCSConnection(t, context.Background(), box, "gitlab", f.server.URL+"/gitlab")
	f.issueID = dbfx.Issue(t, "GitLab merge task", testutil.Cols{"status": "in_progress"})
	dbfx.Cleanup(t, "DELETE FROM vcs_merge_authorization WHERE workspace_id=$1", testWorkspaceID)
	dbfx.Cleanup(t, "DELETE FROM issue_vcs_pull_request WHERE issue_id=$1", f.issueID)
	dbfx.Cleanup(t, "DELETE FROM vcs_pull_request WHERE connection_id=$1", f.connectionID)
	dbfx.Cleanup(t, "DELETE FROM vcs_connection WHERE id=$1", f.connectionID)
	var linked GitLabMergeRequestResponse
	testutil.Call(t, testHandler.LinkGitLabMergeRequest, f.req(http.MethodPost, map[string]any{"url": f.mr.WebURL})).Want(http.StatusOK).JSON(&linked)
	f.prID = linked.PullRequestID
	if linked.ProjectPath != "group/subgroup/repo" || linked.Number != 17 || !linked.CanMerge || !linked.CanAuthorize || linked.State != "open" {
		t.Fatalf("snapshot %+v", linked)
	}
	return f
}

func (f *gitLabHandlerFixture) req(method string, body any) *http.Request {
	r := newRequest(method, "/api/issues/"+f.issueID, body)
	c := chi.NewRouteContext()
	c.URLParams.Add("id", f.issueID)
	c.URLParams.Add("pullRequestId", f.prID)
	return r.WithContext(context.WithValue(r.Context(), chi.RouteCtxKey, c))
}

func (f *gitLabHandlerFixture) machineReq(body any, agentID, taskID string) *http.Request {
	r := f.req(http.MethodPost, body)
	r.Header.Set("X-Actor-Source", "task_token")
	r.Header.Set("X-Agent-ID", agentID)
	r.Header.Set("X-Task-ID", taskID)
	return r
}

func (f *gitLabHandlerFixture) authorize(agentID string) {
	f.t.Helper()
	testutil.Call(f.t, testHandler.AuthorizeGitLabMergeRequest, f.req(http.MethodPost, map[string]any{"sha": f.mr.SHA, "agent_id": agentID})).Want(http.StatusOK)
}

func TestGitLabActiveLinkNoWebhookAndScope(t *testing.T) {
	f := newGitLabHandlerFixture(t)
	// No webhook delivery is needed to create the mirror and issue link.
	var out GitLabMergeRequestResponse
	testutil.Call(t, testHandler.GetGitLabMergeRequest, f.req(http.MethodGet, nil)).Want(http.StatusOK).JSON(&out)
	if out.PullRequestID != f.prID || out.SHA != f.mr.SHA {
		t.Fatalf("refresh %+v", out)
	}
	otherIssue := dbfx.Issue(t, "another issue")
	r := f.req(http.MethodGet, nil)
	chi.RouteContext(r.Context()).URLParams.Keys[0] = "id"
	chi.RouteContext(r.Context()).URLParams.Values[0] = otherIssue
	testutil.Call(t, testHandler.GetGitLabMergeRequest, r).Want(http.StatusNotFound)
	r = f.req(http.MethodGet, nil)
	r.Header.Set("X-Workspace-ID", "00000000-0000-4000-8000-000000000999")
	testutil.Call(t, testHandler.GetGitLabMergeRequest, r).Want(http.StatusNotFound)
	f.mu.Lock()
	before := f.calls
	f.mu.Unlock()
	testutil.Call(t, testHandler.LinkGitLabMergeRequest, f.req(http.MethodPost, map[string]any{"url": "https://unconfigured.test/group/repo/-/merge_requests/17"})).Want(http.StatusBadRequest)
	f.mu.Lock()
	after := f.calls
	f.mu.Unlock()
	if after != before {
		t.Fatal("unconfigured URL received provider request")
	}
}

func TestGitLabHumanMergeRejectsUnsafeStates(t *testing.T) {
	f := newGitLabHandlerFixture(t)
	base := f.mr
	for _, tc := range []struct {
		name string
		edit func(*vcs.GitLabMergeRequest)
		sha  string
	}{
		{"conflict", func(m *vcs.GitLabMergeRequest) { m.HasConflicts = true }, base.SHA},
		{"failed CI", func(m *vcs.GitLabMergeRequest) { m.HeadPipeline = &vcs.GitLabPipeline{Status: "failed", SHA: base.SHA} }, base.SHA},
		{"review required", func(m *vcs.GitLabMergeRequest) { m.DetailedMergeStatus = "not_approved" }, base.SHA},
		{"forced removal requires opt-in", func(m *vcs.GitLabMergeRequest) { m.ForceRemoveSourceBranch = true }, base.SHA},
		{"stale SHA", func(*vcs.GitLabMergeRequest) {}, "old"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f.mu.Lock()
			f.mr = base
			tc.edit(&f.mr)
			f.mu.Unlock()
			testutil.Call(t, testHandler.MergeGitLabMergeRequest, f.req(http.MethodPost, map[string]any{"sha": tc.sha})).Want(http.StatusConflict)
		})
	}
	f.mu.Lock()
	if f.mergeCalls != 0 {
		t.Fatal("unsafe state reached merge API")
	}
	f.mr = base
	f.mu.Unlock()
	var out GitLabMergeRequestResponse
	testutil.Call(t, testHandler.MergeGitLabMergeRequest, f.req(http.MethodPost, map[string]any{"sha": base.SHA})).Want(http.StatusOK).JSON(&out)
	if out.State != "merged" || out.MergeCommitSHA == nil || out.CanMerge {
		t.Fatalf("merge snapshot %+v", out)
	}
}

func TestGitLabAgentGrantBindingAndRetry(t *testing.T) {
	f := newGitLabHandlerFixture(t)
	agent := dbfx.Agent(t, "authorized agent", "")
	other := dbfx.Agent(t, "other agent", "")
	task := dbfx.Task(t, agent, testutil.Cols{"issue_id": f.issueID})
	otherTask := dbfx.Task(t, agent, testutil.Cols{"issue_id": dbfx.Issue(t, "other task issue")})
	body := map[string]any{"sha": f.mr.SHA}
	testutil.Call(t, testHandler.MergeGitLabMergeRequest, f.machineReq(body, agent, task)).Want(http.StatusForbidden)
	f.authorize(agent)
	for _, tc := range []struct {
		name, agent, task, source string
		body                      any
	}{
		{"wrong agent", other, task, "task_token", body},
		{"wrong issue task", agent, otherTask, "task_token", body},
		{"missing task", agent, "", "task_token", body},
		{"cloud PAT", agent, task, "cloud_pat", body},
		{"flags", agent, task, "task_token", map[string]any{"sha": f.mr.SHA, "squash": true}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := f.machineReq(tc.body, tc.agent, tc.task)
			r.Header.Set("X-Actor-Source", tc.source)
			testutil.Call(t, testHandler.MergeGitLabMergeRequest, r).Want(http.StatusForbidden)
		})
	}
	testutil.Call(t, testHandler.AuthorizeGitLabMergeRequest, f.machineReq(map[string]any{"sha": f.mr.SHA, "agent_id": agent}, agent, task)).Want(http.StatusForbidden)
	testutil.Call(t, testHandler.RevokeGitLabMergeAuthorization, f.machineReq(nil, agent, task)).Want(http.StatusForbidden)
	dbfx.Exec(t, "UPDATE vcs_merge_authorization SET expires_at=now()-interval '1 second' WHERE pull_request_id=$1", f.prID)
	testutil.Call(t, testHandler.MergeGitLabMergeRequest, f.machineReq(body, agent, task)).Want(http.StatusForbidden)
	f.authorize(agent)
	f.mu.Lock()
	f.mergeError = http.StatusConflict
	f.mu.Unlock()
	recorder := testutil.Call(t, testHandler.MergeGitLabMergeRequest, f.machineReq(body, agent, task)).Want(http.StatusConflict)
	if strings.Contains(recorder.Body.String(), "tok") {
		t.Fatal("upstream secret leaked")
	}
	grant, err := testHandler.Queries.GetVCSMergeAuthorization(context.Background(), db.GetVCSMergeAuthorizationParams{WorkspaceID: parseUUID(testWorkspaceID), IssueID: parseUUID(f.issueID), PullRequestID: parseUUID(f.prID)})
	if err != nil || grant.ConsumedAt.Valid {
		t.Fatalf("failed merge must retain grant: %+v err=%v", grant, err)
	}
	f.mu.Lock()
	f.mergeError = 0
	f.mu.Unlock()
	var out GitLabMergeRequestResponse
	testutil.Call(t, testHandler.MergeGitLabMergeRequest, f.machineReq(body, agent, task)).Want(http.StatusOK).JSON(&out)
	if out.State != "merged" || out.Authorization != nil {
		t.Fatalf("merged grant should be consumed: %+v", out)
	}
}

func TestGitLabGrantSHAChangeInvalidates(t *testing.T) {
	f := newGitLabHandlerFixture(t)
	agent := dbfx.Agent(t, "SHA bound agent", "")
	f.authorize(agent)
	f.mu.Lock()
	f.mr.SHA = strings.Repeat("c", 40)
	f.mu.Unlock()
	var out GitLabMergeRequestResponse
	testutil.Call(t, testHandler.GetGitLabMergeRequest, f.req(http.MethodGet, nil)).Want(http.StatusOK).JSON(&out)
	if out.Authorization != nil {
		t.Fatalf("changed SHA retained grant %+v", out)
	}
	var count int
	dbfx.QueryRow(t, "SELECT count(*) FROM vcs_merge_authorization WHERE pull_request_id=$1", f.prID).Scan(&count)
	if count != 0 {
		t.Fatalf("stale grant still stored: %d", count)
	}
}

func TestGitLabGrantTargetChangeAndRevoke(t *testing.T) {
	f := newGitLabHandlerFixture(t)
	agent := dbfx.Agent(t, "target bound agent", "")
	f.authorize(agent)
	f.mu.Lock()
	f.mr.TargetBranch = "release"
	f.mu.Unlock()
	var out GitLabMergeRequestResponse
	testutil.Call(t, testHandler.GetGitLabMergeRequest, f.req(http.MethodGet, nil)).Want(http.StatusOK).JSON(&out)
	if out.Authorization != nil {
		t.Fatal("target change must invalidate grant even when SHA is unchanged")
	}
	f.authorize(agent)
	testutil.Call(t, testHandler.RevokeGitLabMergeAuthorization, f.req(http.MethodDelete, nil)).Want(http.StatusNoContent)
	testutil.Call(t, testHandler.GetGitLabMergeRequest, f.req(http.MethodGet, nil)).Want(http.StatusOK).JSON(&out)
	if out.Authorization != nil {
		t.Fatal("revoked grant still visible")
	}
}

func TestGitLabHumanManagementRoles(t *testing.T) {
	f := newGitLabHandlerFixture(t)
	user := dbfx.User(t, "plain member", fmt.Sprintf("gitlab-member-%d@test.invalid", time.Now().UnixNano()))
	dbfx.Member(t, testWorkspaceID, user, "member")
	agent := dbfx.Agent(t, "grant target", "")
	r := f.req(http.MethodPost, map[string]any{"sha": f.mr.SHA, "agent_id": agent})
	r.Header.Set("X-User-ID", user)
	testutil.Call(t, testHandler.AuthorizeGitLabMergeRequest, r).Want(http.StatusForbidden)
	r = f.req(http.MethodPost, map[string]any{"sha": f.mr.SHA})
	r.Header.Set("X-User-ID", user)
	testutil.Call(t, testHandler.MergeGitLabMergeRequest, r).Want(http.StatusForbidden)
	r = vcsHandlerRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/vcs/connections/"+f.connectionID+"/check", nil, f.connectionID)
	r.Header.Set("X-User-ID", user)
	testutil.Call(t, testHandler.CheckVCSConnection, r).Want(http.StatusForbidden)
	foreignWorkspace := dbfx.Workspace(t, "foreign workspace", fmt.Sprintf("gitlab-foreign-%d", time.Now().UnixNano()))
	foreignAgent := dbfx.Agent(t, "foreign agent", "", testutil.Cols{"workspace_id": foreignWorkspace})
	testutil.Call(t, testHandler.AuthorizeGitLabMergeRequest, f.req(http.MethodPost, map[string]any{"sha": f.mr.SHA, "agent_id": foreignAgent})).Want(http.StatusNotFound)
}

func TestGitLabConnectionCheckAndUpdateSecrets(t *testing.T) {
	box := withVCSBox(t)
	var token string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		token = r.Header.Get("PRIVATE-TOKEN")
		if r.URL.Path != "/api/v4/user" {
			http.NotFound(w, r)
			return
		}
		if token == "reject" {
			http.Error(w, "reject secret", 401)
			return
		}
		fmt.Fprint(w, `{"username":"updated-user"}`)
	}))
	defer server.Close()
	connID := seedVCSConnection(t, context.Background(), box, "gitlab", server.URL)
	dbfx.Cleanup(t, "DELETE FROM vcs_connection WHERE id=$1", connID)
	before, err := testHandler.Queries.GetVCSConnectionByID(context.Background(), parseUUID(connID))
	if err != nil {
		t.Fatal(err)
	}
	check := vcsHandlerRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/vcs/connections/"+connID+"/check", nil, connID)
	recorder := testutil.Call(t, testHandler.CheckVCSConnection, check).Want(http.StatusOK)
	if token != "tok" || strings.Contains(recorder.Body.String(), before.AccessTokenEncrypted) || strings.Contains(recorder.Body.String(), "webhook_secret") {
		t.Fatal("check credential flow or redaction failed")
	}
	update := func(value string) *http.Request {
		return vcsHandlerRequest(http.MethodPut, "/api/workspaces/"+testWorkspaceID+"/vcs/connections/"+connID, map[string]any{"access_token": value}, connID)
	}
	var out VCSConnectionResponse
	recorder = testutil.Call(t, testHandler.UpdateVCSConnection, update("new-secret-token")).Want(http.StatusOK).JSON(&out)
	if out.AccountLogin != "updated-user" || strings.Contains(recorder.Body.String(), "new-secret-token") {
		t.Fatalf("update redaction or identity %+v", out)
	}
	after, err := testHandler.Queries.GetVCSConnectionByID(context.Background(), parseUUID(connID))
	if err != nil {
		t.Fatal(err)
	}
	plain, err := testHandler.openVCSSecret(after.AccessTokenEncrypted)
	if err != nil || plain != "new-secret-token" || after.WebhookSecretEncrypted != before.WebhookSecretEncrypted {
		t.Fatal("update must encrypt token without rotating webhook")
	}
	testutil.Call(t, testHandler.UpdateVCSConnection, update("reject")).Want(http.StatusBadRequest)
	for _, source := range []string{"task_token", "cloud_pat"} {
		r := update("bad")
		r.Header.Set("X-Actor-Source", source)
		testutil.Call(t, testHandler.UpdateVCSConnection, r).Want(http.StatusForbidden)
	}
	r := check.Clone(check.Context())
	r.Header.Set("X-Actor-Source", "task_token")
	testutil.Call(t, testHandler.CheckVCSConnection, r).Want(http.StatusForbidden)
	r = check.Clone(check.Context())
	chi.RouteContext(r.Context()).URLParams.Values[0] = "00000000-0000-4000-8000-000000000999"
	testutil.Call(t, testHandler.CheckVCSConnection, r).Want(http.StatusNotFound)
}
