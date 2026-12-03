package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func agentDraftFixture(t *testing.T) (*testutil.Fixture, func(map[string]any) *http.Request) {
	t.Helper()
	if testHandler == nil || testPool == nil {
		t.Fatal("isolated database fixture is required")
	}
	ws := dbfx.Workspace(t, "Agent draft", "agent-draft-"+uuid.NewString())
	user := dbfx.User(t, "Draft owner", uuid.NewString()+"@multica.test")
	dbfx.Member(t, ws, user, "member")
	fx := testutil.New(testPool, ws, user)
	return fx, func(body map[string]any) *http.Request {
		req := newRequestAs(user, http.MethodPost, "/api/agents", body)
		req.Header.Set("X-Workspace-ID", ws)
		member, err := testHandler.Queries.GetMemberByUserAndWorkspace(req.Context(), db.GetMemberByUserAndWorkspaceParams{
			UserID: parseUUID(user), WorkspaceID: parseUUID(ws),
		})
		if err != nil {
			t.Fatal(err)
		}
		return req.WithContext(middleware.SetMemberContext(req.Context(), ws, member))
	}
}

func agentDraftSideEffects(t *testing.T, fx *testutil.Fixture) []int {
	t.Helper()
	return []int{
		fx.Count(t, `SELECT count(*) FROM agent_runtime WHERE workspace_id=$1`, fx.WorkspaceID),
		fx.Count(t, `SELECT count(*) FROM agent_skill s JOIN agent a ON a.id=s.agent_id WHERE a.workspace_id=$1`, fx.WorkspaceID),
		fx.Count(t, `SELECT count(*) FROM agent_task_queue q JOIN agent a ON a.id=q.agent_id WHERE a.workspace_id=$1`, fx.WorkspaceID),
		fx.Count(t, `SELECT count(*) FROM chat_session WHERE workspace_id=$1`, fx.WorkspaceID),
		fx.Count(t, `SELECT count(*) FROM agent WHERE workspace_id=$1 AND kind='system'`, fx.WorkspaceID),
	}
}

func TestAgentDraftCreate_UnboundHasNoExecutionSideEffects(t *testing.T) {
	fx, request := agentDraftFixture(t)
	before := agentDraftSideEffects(t, fx)
	var out AgentResponse
	testutil.Call(t, testHandler.CreateAgent, request(map[string]any{
		"name": "Draft Engineer", "instructions": "Read-only design", "save_as_draft": true,
	})).Want(http.StatusCreated).JSON(&out)
	t.Cleanup(func() { fx.Exec(t, `DELETE FROM agent WHERE id=$1 AND workspace_id=$2`, out.ID, fx.WorkspaceID) })
	if out.RuntimeID != "" || out.RuntimeBound || out.Status != "offline" || out.RuntimeMode != "local" {
		t.Fatalf("unexpected draft binding: runtime=%q bound=%v status=%q mode=%q", out.RuntimeID, out.RuntimeBound, out.Status, out.RuntimeMode)
	}
	if out.OwnerID == nil || *out.OwnerID != fx.UserID || out.Visibility != "private" || out.PermissionMode != "private" {
		t.Fatalf("unexpected draft owner/access: %+v", out)
	}
	if out.Instructions != "Read-only design" || len(out.Skills) != 0 || out.MaxConcurrentTasks != 6 {
		t.Fatalf("draft fields or defaults changed: %+v", out)
	}
	row, err := testHandler.Queries.GetAgent(context.Background(), parseUUID(out.ID))
	if err != nil {
		t.Fatal(err)
	}
	if row.RuntimeID.Valid || row.Model.Valid || row.ThinkingLevel.Valid || row.ServiceTier.Valid {
		t.Fatalf("draft persisted execution binding/overrides: %+v", row)
	}
	for i, n := range agentDraftSideEffects(t, fx) {
		if n != before[i] {
			t.Fatalf("execution side effect %d changed from %d to %d", i, before[i], n)
		}
	}
}

func TestAgentDraftCreate_RejectsRuntimeAndExecutionFields(t *testing.T) {
	fx, request := agentDraftFixture(t)
	cases := []struct {
		field  string
		value  any
		reason string
	}{
		{"runtime_id", nil, "agent_draft_runtime_conflict"},
		{"RUNTIME_ID", nil, "agent_draft_runtime_conflict"},
		{"MODEL", "codex", "agent_draft_execution_config_not_allowed"},
		{"runtime_id", "", "agent_draft_runtime_conflict"},
		{"runtime_id", uuid.NewString(), "agent_draft_runtime_conflict"},
		{"save_as_draft", nil, "agent_draft_invalid_intent"},
		{"save_as_draft", "true", ""},
		{"model", "codex", "agent_draft_execution_config_not_allowed"},
		{"thinking_level", "high", "agent_draft_execution_config_not_allowed"},
		{"service_tier", "priority", "agent_draft_execution_config_not_allowed"},
		{"runtime_config", map[string]any{"provider": "codex"}, "agent_draft_execution_config_not_allowed"},
		{"custom_env", map[string]string{"TOKEN": "test-value"}, "agent_draft_execution_config_not_allowed"},
		{"custom_args", []string{"--option"}, "agent_draft_execution_config_not_allowed"},
		{"mcp_config", map[string]any{"servers": map[string]any{}}, "agent_draft_execution_config_not_allowed"},
		{"composio_toolkit_allowlist", []string{"github"}, "agent_draft_execution_config_not_allowed"},
		{"skill_ids", []string{uuid.NewString()}, "agent_draft_execution_config_not_allowed"},
		{"conversation_starters", []map[string]string{{"label": "Run", "prompt": "Run task"}}, "agent_draft_execution_config_not_allowed"},
		{"custom_args", map[string]any{}, ""},
	}
	for _, tc := range cases {
		t.Run(tc.field+"/"+tc.reason, func(t *testing.T) {
			body := map[string]any{"name": "Rejected draft", "save_as_draft": true}
			body[tc.field] = tc.value
			response := testutil.Call(t, testHandler.CreateAgent, request(body)).Want(http.StatusBadRequest)
			if tc.reason != "" {
				var problem struct {
					ReasonCode string `json:"reason_code"`
				}
				response.JSON(&problem)
				if problem.ReasonCode != tc.reason {
					t.Fatalf("reason=%q, want %q", problem.ReasonCode, tc.reason)
				}
			}
			if n := fx.Count(t, `SELECT count(*) FROM agent WHERE workspace_id=$1`, fx.WorkspaceID); n != 0 {
				t.Fatalf("rejected request created %d agents", n)
			}
		})
	}
}

func TestAgentDraftCreate_EmptyExecutionFields(t *testing.T) {
	fx, request := agentDraftFixture(t)
	var out AgentResponse
	testutil.Call(t, testHandler.CreateAgent, request(map[string]any{
		"name": "Empty draft", "save_as_draft": true, "runtime_config": map[string]any{},
		"custom_env": nil, "custom_args": []string{}, "mcp_config": map[string]any{},
		"skill_ids": []string{}, "conversation_starters": []any{}, "model": nil,
		"thinking_level": "", "service_tier": nil, "composio_toolkit_allowlist": []string{},
	})).Want(http.StatusCreated).JSON(&out)
	t.Cleanup(func() { fx.Exec(t, `DELETE FROM agent WHERE id=$1 AND workspace_id=$2`, out.ID, fx.WorkspaceID) })
	row, err := testHandler.Queries.GetAgent(context.Background(), parseUUID(out.ID))
	if err != nil {
		t.Fatal(err)
	}
	if row.RuntimeID.Valid || len(row.McpConfig) != 0 || row.Model.Valid {
		t.Fatalf("empty fields created execution config: %+v", row)
	}
	var config map[string]any
	if err := json.Unmarshal(row.RuntimeConfig, &config); err != nil || len(config) != 0 {
		t.Fatalf("runtime config=%s err=%v", row.RuntimeConfig, err)
	}
}

func TestAgentDraftCreate_BoundContractUnchanged(t *testing.T) {
	fx, request := agentDraftFixture(t)
	other := dbfx.User(t, "Other owner", uuid.NewString()+"@multica.test")
	dbfx.Member(t, fx.WorkspaceID, other, "member")
	foreignWS := dbfx.Workspace(t, "Other workspace", "draft-other-"+uuid.NewString())
	foreignFX := testutil.New(testPool, foreignWS, other)
	foreignRuntime := foreignFX.Runtime(t, "Foreign runtime")
	privateRuntime := fx.Runtime(t, "Private other runtime", testutil.Cols{"owner_id": other})
	ownRuntime := fx.Runtime(t, "Own runtime", testutil.Cols{"status": "offline", "provider": "codex"})
	for _, tc := range []struct {
		runtime  any
		provided bool
		status   int
	}{
		{nil, false, 400}, {uuid.NewString(), true, 400}, {"bad-uuid", true, 400},
		{foreignRuntime, true, 400}, {privateRuntime, true, 403},
	} {
		body := map[string]any{"name": "Bound rejected", "save_as_draft": false}
		if tc.provided {
			body["runtime_id"] = tc.runtime
		}
		testutil.Call(t, testHandler.CreateAgent, request(body)).Want(tc.status)
	}
	var out AgentResponse
	testutil.Call(t, testHandler.CreateAgent, request(map[string]any{"name": "Bound control", "runtime_id": ownRuntime})).Want(201).JSON(&out)
	t.Cleanup(func() { fx.Exec(t, `DELETE FROM agent WHERE id=$1 AND workspace_id=$2`, out.ID, fx.WorkspaceID) })
	if out.RuntimeID != ownRuntime || !out.RuntimeBound {
		t.Fatalf("bound request became draft: %+v", out)
	}
	testutil.Call(t, testHandler.CreateAgent, request(map[string]any{"name": "Invalid provider override", "runtime_id": ownRuntime, "service_tier": "invalid tier!"})).Want(400)
	if n := fx.Count(t, `SELECT count(*) FROM agent WHERE workspace_id=$1`, fx.WorkspaceID); n != 1 {
		t.Fatalf("bound contract created %d agents, want 1", n)
	}
}

func TestAgentDraftCreate_MembershipRevokedBeforeTransaction(t *testing.T) {
	fx, request := agentDraftFixture(t)
	h := *testHandler
	req := request(map[string]any{"name": "Revoked draft", "save_as_draft": true})
	changed := false
	h.TxStarter = privacyBeginHook(func(ctx context.Context) (pgx.Tx, error) {
		changed = true
		fx.Exec(t, `DELETE FROM member WHERE workspace_id=$1 AND user_id=$2`, fx.WorkspaceID, fx.UserID)
		return testPool.Begin(ctx)
	})
	response := testutil.Call(t, h.CreateAgent, req)
	if response.Code == http.StatusCreated {
		var created AgentResponse
		response.JSON(&created)
		t.Cleanup(func() { fx.Exec(t, `DELETE FROM agent WHERE id=$1 AND workspace_id=$2`, created.ID, fx.WorkspaceID) })
	}
	if !changed {
		t.Fatal("test did not reach post-membership-preflight transaction")
	}
	response.Want(http.StatusNotFound)
	if n := fx.Count(t, `SELECT count(*) FROM agent WHERE workspace_id=$1`, fx.WorkspaceID); n != 0 {
		t.Fatalf("revoked membership still created %d agents", n)
	}
}

func TestAgentDraftCreate_ValidationAndConflict(t *testing.T) {
	fx, request := agentDraftFixture(t)
	for _, body := range []map[string]any{
		{"name": "", "save_as_draft": true},
		{"name": "Long description", "description": strings.Repeat("x", maxAgentDescriptionLength+1), "save_as_draft": true},
		{"name": "Invalid concurrency", "max_concurrent_tasks": 0, "save_as_draft": true},
		{"name": "Invalid permission", "permission_mode": "invalid", "save_as_draft": true},
	} {
		testutil.Call(t, testHandler.CreateAgent, request(body)).Want(400)
	}
	var out AgentResponse
	body := map[string]any{"name": "Unique draft", "save_as_draft": true}
	testutil.Call(t, testHandler.CreateAgent, request(body)).Want(201).JSON(&out)
	t.Cleanup(func() { fx.Exec(t, `DELETE FROM agent WHERE id=$1 AND workspace_id=$2`, out.ID, fx.WorkspaceID) })
	testutil.Call(t, testHandler.CreateAgent, request(body)).Want(409)
	if n := fx.Count(t, `SELECT count(*) FROM agent WHERE workspace_id=$1`, fx.WorkspaceID); n != 1 {
		t.Fatalf("conflicting draft inserted %d agents", n)
	}
}
