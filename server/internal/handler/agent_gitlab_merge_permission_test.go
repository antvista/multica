package handler

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func agentGitLabPermissionRequest(agentID, method string, body any) *http.Request {
	return withURLParam(newRequest(method, "/api/agents/"+agentID+"/gitlab-merge-permissions", body), "id", agentID)
}

func setTestAgentGitLabPermission(t *testing.T, agent, connection string, squash, remove bool) {
	t.Helper()
	dbfx.Cleanup(t, "DELETE FROM agent_gitlab_merge_permission WHERE agent_id=$1", agent)
	var out AgentGitLabMergePermissionsResponse
	testutil.Call(t, testHandler.PutAgentGitLabMergePermissions, agentGitLabPermissionRequest(agent, http.MethodPut, map[string]any{"permissions": []AgentGitLabMergePermission{{ConnectionID: connection, ProjectPath: "group/subgroup/repo", TargetBranches: []string{"main"}, AllowSquash: squash, AllowRemoveSourceBranch: remove}}})).Want(http.StatusOK).JSON(&out)
	if !out.Available || !out.CanManage || len(out.Permissions) != 1 {
		t.Fatalf("permission response %+v", out)
	}
}

func TestAgentGitLabPermissionMachineManagementDenied(t *testing.T) {
	h := &Handler{}
	for _, source := range []string{"task_token", "cloud_pat"} {
		r := httptest.NewRequest(http.MethodPut, "/", strings.NewReader(`{"permissions":[]}`))
		r.Header.Set("X-Actor-Source", source)
		testutil.Call(t, h.PutAgentGitLabMergePermissions, r).Want(http.StatusForbidden)
	}
}

func TestAgentGitLabPersistentMergeAndRevoke(t *testing.T) {
	f := newGitLabHandlerFixture(t)
	agent := dbfx.Agent(t, "persistent merge agent", "")
	task := dbfx.Task(t, agent, testutil.Cols{"issue_id": f.issueID})
	body := map[string]any{"sha": f.mr.SHA}
	setTestAgentGitLabPermission(t, agent, f.connectionID, false, false)
	var permissionsOut AgentGitLabMergePermissionsResponse
	machineRead := agentGitLabPermissionRequest(agent, http.MethodGet, nil)
	machineRead.Header.Set("X-Actor-Source", "task_token")
	machineRead.Header.Set("X-Agent-ID", agent)
	machineRead.Header.Set("X-Task-ID", task)
	testutil.Call(t, testHandler.GetAgentGitLabMergePermissions, machineRead).Want(http.StatusOK).JSON(&permissionsOut)
	if permissionsOut.CanManage || len(permissionsOut.Permissions) != 1 {
		t.Fatalf("task permission read %+v", permissionsOut)
	}
	var snapshot GitLabMergeRequestResponse
	testutil.Call(t, testHandler.GetGitLabMergeRequest, f.machineReq(nil, agent, task)).Want(http.StatusOK).JSON(&snapshot)
	if !snapshot.CanMerge || snapshot.AuthorizationSource == nil || *snapshot.AuthorizationSource != "agent" || snapshot.Authorization != nil {
		t.Fatalf("persistent snapshot %+v", snapshot)
	}
	for _, tc := range []struct {
		name        string
		body        any
		agent, task string
	}{
		{"squash", map[string]any{"sha": f.mr.SHA, "squash": true}, agent, task},
		{"remove", map[string]any{"sha": f.mr.SHA, "remove_source_branch": true}, agent, task},
		{"wrong agent", body, dbfx.Agent(t, "unapproved copy", ""), task},
		{"other issue", body, agent, dbfx.Task(t, agent, testutil.Cols{"issue_id": dbfx.Issue(t, "unrelated")})},
	} {
		t.Run(tc.name, func(t *testing.T) {
			testutil.Call(t, testHandler.MergeGitLabMergeRequest, f.machineReq(tc.body, tc.agent, tc.task)).Want(http.StatusForbidden)
		})
	}
	testutil.Call(t, testHandler.MergeGitLabMergeRequest, f.machineReq(map[string]any{"sha": "old"}, agent, task)).Want(http.StatusConflict)
	dbfx.Exec(t, "UPDATE agent SET archived_at=now() WHERE id=$1", agent)
	testutil.Call(t, testHandler.MergeGitLabMergeRequest, f.machineReq(body, agent, task)).Want(http.StatusForbidden)
	dbfx.Exec(t, "UPDATE agent SET archived_at=NULL WHERE id=$1", agent)
	dbfx.Exec(t, "UPDATE agent_task_queue SET status='completed' WHERE id=$1", task)
	testutil.Call(t, testHandler.MergeGitLabMergeRequest, f.machineReq(body, agent, task)).Want(http.StatusForbidden)
	dbfx.Exec(t, "UPDATE agent_task_queue SET status='running' WHERE id=$1", task)
	testutil.Call(t, testHandler.PutAgentGitLabMergePermissions, agentGitLabPermissionRequest(agent, http.MethodPut, map[string]any{"permissions": []any{}})).Want(http.StatusOK)
	testutil.Call(t, testHandler.MergeGitLabMergeRequest, f.machineReq(body, agent, task)).Want(http.StatusForbidden)
	// The existing per-MR flow remains a separate fallback after revocation.
	f.authorize(agent)
	testutil.Call(t, testHandler.GetGitLabMergeRequest, f.machineReq(nil, agent, task)).Want(http.StatusOK).JSON(&snapshot)
	if snapshot.AuthorizationSource == nil || *snapshot.AuthorizationSource != "mr" {
		t.Fatalf("fallback snapshot %+v", snapshot)
	}
	setTestAgentGitLabPermission(t, agent, f.connectionID, true, true)
	var out GitLabMergeRequestResponse
	testutil.Call(t, testHandler.MergeGitLabMergeRequest, f.machineReq(map[string]any{"sha": f.mr.SHA, "squash": true, "remove_source_branch": true}, agent, task)).Want(http.StatusOK).JSON(&out)
	if out.State != "merged" {
		t.Fatalf("merge %+v", out)
	}
	if dbfx.Count(t, "SELECT count(*) FROM agent_gitlab_merge_permission WHERE agent_id=$1", agent) != 1 {
		t.Fatal("merge consumed persistent permission")
	}
	grant, err := testHandler.Queries.GetVCSMergeAuthorization(context.Background(), db.GetVCSMergeAuthorizationParams{WorkspaceID: parseUUID(testWorkspaceID), IssueID: parseUUID(f.issueID), PullRequestID: parseUUID(f.prID)})
	if err != nil || grant.ConsumedAt.Valid {
		t.Fatalf("persistent merge consumed MR grant %+v err=%v", grant, err)
	}
}

func TestAgentGitLabPermissionReadManageScopeAndDeletion(t *testing.T) {
	f := newGitLabHandlerFixture(t)
	agent := dbfx.Agent(t, "permission management", "")
	setTestAgentGitLabPermission(t, agent, f.connectionID, false, false)
	user := dbfx.User(t, "regular permission reader", "gitlab-permission-reader@test.invalid")
	dbfx.Member(t, testWorkspaceID, user, "member")
	r := agentGitLabPermissionRequest(agent, http.MethodGet, nil)
	r.Header.Set("X-User-ID", user)
	testutil.Call(t, testHandler.GetAgentGitLabMergePermissions, r).Want(http.StatusForbidden)
	// Ordinary members may inspect their own agent, but ownership does not confer admin management.
	dbfx.Exec(t, "UPDATE agent SET owner_id=$2 WHERE id=$1", agent, user)
	var out AgentGitLabMergePermissionsResponse
	testutil.Call(t, testHandler.GetAgentGitLabMergePermissions, r).Want(http.StatusOK).JSON(&out)
	if out.CanManage || len(out.Permissions) != 1 {
		t.Fatalf("member response %+v", out)
	}
	r = agentGitLabPermissionRequest(agent, http.MethodPut, map[string]any{"permissions": []any{}})
	r.Header.Set("X-User-ID", user)
	testutil.Call(t, testHandler.PutAgentGitLabMergePermissions, r).Want(http.StatusForbidden)
	r = agentGitLabPermissionRequest(agent, http.MethodGet, nil)
	r.Header.Set("X-Workspace-ID", "00000000-0000-4000-8000-000000000999")
	testutil.Call(t, testHandler.GetAgentGitLabMergePermissions, r).Want(http.StatusNotFound)
	for _, permissions := range []any{nil, []AgentGitLabMergePermission{{ConnectionID: "00000000-0000-4000-8000-000000000999", ProjectPath: "group/repo", TargetBranches: []string{"main"}}}} {
		testutil.Call(t, testHandler.PutAgentGitLabMergePermissions, agentGitLabPermissionRequest(agent, http.MethodPut, map[string]any{"permissions": permissions})).Want(http.StatusBadRequest)
	}
	otherWorkspace := dbfx.Workspace(t, "Other permission workspace", "gitlab-permission-other-workspace")
	foreignConnection := dbfx.Insert(t, "vcs_connection", testutil.Cols{"workspace_id": otherWorkspace, "provider": "gitlab", "instance_url": "https://other.test", "account_login": "other", "access_token_encrypted": "", "webhook_secret_encrypted": ""})
	githubConnection := dbfx.Insert(t, "vcs_connection", testutil.Cols{"workspace_id": testWorkspaceID, "provider": "github", "instance_url": "https://github.test", "account_login": "other", "access_token_encrypted": "", "webhook_secret_encrypted": ""})
	for _, conn := range []string{foreignConnection, githubConnection} {
		testutil.Call(t, testHandler.PutAgentGitLabMergePermissions, agentGitLabPermissionRequest(agent, http.MethodPut, map[string]any{"permissions": []AgentGitLabMergePermission{{ConnectionID: conn, ProjectPath: "group/repo", TargetBranches: []string{"main"}}}})).Want(http.StatusBadRequest)
	}
	if dbfx.Count(t, "SELECT count(*) FROM agent_gitlab_merge_permission WHERE agent_id=$1", agent) != 1 {
		t.Fatal("invalid replacement changed existing permission")
	}
	h := *testHandler
	h.cfg.VCSIntegrationEnabled = false
	testutil.Call(t, h.GetAgentGitLabMergePermissions, agentGitLabPermissionRequest(agent, http.MethodGet, nil)).Want(http.StatusOK).JSON(&out)
	if out.Available || out.CanManage || len(out.Permissions) != 0 {
		t.Fatalf("disabled response %+v", out)
	}
	testutil.Call(t, h.PutAgentGitLabMergePermissions, agentGitLabPermissionRequest(agent, http.MethodPut, map[string]any{"permissions": []any{}})).Want(http.StatusNotFound)
	h.cfg.VCSIntegrationEnabled = true
	h.VCSSecretBox = nil
	testutil.Call(t, h.GetAgentGitLabMergePermissions, agentGitLabPermissionRequest(agent, http.MethodGet, nil)).Want(http.StatusOK).JSON(&out)
	if out.Available || out.CanManage || len(out.Permissions) != 0 {
		t.Fatalf("unconfigured response %+v", out)
	}
	r = withURLParam(newRequest(http.MethodDelete, "/", nil), "id", testWorkspaceID)
	chi.RouteContext(r.Context()).URLParams.Add("connectionId", f.connectionID)
	testutil.Call(t, testHandler.DeleteVCSConnection, r).Want(http.StatusNoContent)
	if dbfx.Count(t, "SELECT count(*) FROM agent_gitlab_merge_permission WHERE agent_id=$1", agent) != 0 {
		t.Fatal("connection deletion left permissions")
	}
}

type failAgentGitLabPermissionTx struct{ pgx.Tx }

func (tx failAgentGitLabPermissionTx) Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error) {
	if strings.Contains(sql, "INSERT INTO agent_gitlab_merge_permission") {
		return pgconn.CommandTag{}, errors.New("injected permission persistence failure")
	}
	return tx.Tx.Exec(ctx, sql, args...)
}

func TestCreateAgentGitLabPermissionsAtomicAndNoInheritance(t *testing.T) {
	f := newGitLabHandlerFixture(t)
	permissions := []AgentGitLabMergePermission{{ConnectionID: f.connectionID, ProjectPath: "group/subgroup/repo", TargetBranches: []string{"main"}}}
	body := map[string]any{"name": "atomic permission agent", "runtime_id": testRuntimeID, "gitlab_merge_permissions": permissions}
	h := *testHandler
	h.TxStarter = privacyBeginHook(func(ctx context.Context) (pgx.Tx, error) {
		tx, err := testPool.Begin(ctx)
		if err != nil {
			return nil, err
		}
		return failAgentGitLabPermissionTx{tx}, nil
	})
	testutil.Call(t, h.CreateAgent, newRequest(http.MethodPost, "/api/agents", body)).Want(http.StatusInternalServerError)
	if dbfx.Count(t, "SELECT count(*) FROM agent WHERE workspace_id=$1 AND name=$2", testWorkspaceID, body["name"]) != 0 {
		t.Fatal("permission write failure committed agent")
	}
	var created AgentResponse
	testutil.Call(t, testHandler.CreateAgent, newRequest(http.MethodPost, "/api/agents", body)).Want(http.StatusCreated).JSON(&created)
	dbfx.Cleanup(t, "DELETE FROM agent WHERE id=$1", created.ID)
	dbfx.Cleanup(t, "DELETE FROM agent_gitlab_merge_permission WHERE agent_id=$1", created.ID)
	if dbfx.Count(t, "SELECT count(*) FROM agent_gitlab_merge_permission WHERE agent_id=$1 AND authorized_by_id=$2", created.ID, testUserID) != 1 {
		t.Fatal("create did not persist authorization")
	}
	body["name"] = "unapproved cloned configuration"
	delete(body, "gitlab_merge_permissions")
	var copy AgentResponse
	testutil.Call(t, testHandler.CreateAgent, newRequest(http.MethodPost, "/api/agents", body)).Want(http.StatusCreated).JSON(&copy)
	dbfx.Cleanup(t, "DELETE FROM agent WHERE id=$1", copy.ID)
	if dbfx.Count(t, "SELECT count(*) FROM agent_gitlab_merge_permission WHERE agent_id=$1", copy.ID) != 0 {
		t.Fatal("new agent inherited merge permissions")
	}
	member := dbfx.User(t, "nonadmin creator", "gitlab-permission-creator@test.invalid")
	dbfx.Member(t, testWorkspaceID, member, "member")
	body = map[string]any{"name": "member draft no grants", "save_as_draft": true, "gitlab_merge_permissions": []any{}}
	r := newRequest(http.MethodPost, "/api/agents", body)
	r.Header.Set("X-User-ID", member)
	var draft AgentResponse
	testutil.Call(t, testHandler.CreateAgent, r).Want(http.StatusCreated).JSON(&draft)
	dbfx.Cleanup(t, "DELETE FROM agent WHERE id=$1", draft.ID)
	body["name"] = "member forbidden grants"
	body["gitlab_merge_permissions"] = permissions
	r = newRequest(http.MethodPost, "/api/agents", body)
	r.Header.Set("X-User-ID", member)
	testutil.Call(t, testHandler.CreateAgent, r).Want(http.StatusForbidden)
	body["name"] = "machine forbidden grants"
	r = newRequest(http.MethodPost, "/api/agents", body)
	r.Header.Set("X-Actor-Source", "task_token")
	testutil.Call(t, testHandler.CreateAgent, r).Want(http.StatusForbidden)
}
