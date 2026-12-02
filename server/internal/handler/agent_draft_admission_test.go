package handler

import (
	"context"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestAgentDraftAdmission_ChatRefusesWithNoWrites(t *testing.T) {
	fx, request := agentDraftFixture(t)
	var agent AgentResponse
	testutil.Call(t, testHandler.CreateAgent, request(map[string]any{"name": "Chat draft", "save_as_draft": true})).Want(201).JSON(&agent)
	t.Cleanup(func() { fx.Exec(t, `DELETE FROM agent WHERE id=$1`, agent.ID) })
	session := fx.ChatSession(t, agent.ID, testutil.Cols{"explicitly_created_at": testutil.Raw("now()")})
	var sessionUpdatedAt string
	fx.QueryRow(t, `SELECT updated_at::text FROM chat_session WHERE id=$1`, session).Scan(&sessionUpdatedAt)
	req := newRequestAs(fx.UserID, "POST", "/api/chat/sessions/"+session+"/messages", map[string]any{"content": "must not execute"})
	req = testutil.WithURLParams(req.WithContext(request(nil).Context()), "sessionId", session)
	var problem struct {
		ReasonCode string `json:"reason_code"`
	}
	testutil.Call(t, testHandler.SendChatMessage, req).Want(409).JSON(&problem)
	if problem.ReasonCode != "agent_runtime_required" {
		t.Fatalf("reason=%q", problem.ReasonCode)
	}
	if n := fx.Count(t, `SELECT count(*) FROM chat_message WHERE chat_session_id=$1`, session); n != 0 {
		t.Fatalf("refused draft send wrote %d messages", n)
	}
	if n := fx.Count(t, `SELECT count(*) FROM agent_task_queue WHERE agent_id=$1`, agent.ID); n != 0 {
		t.Fatalf("refused draft send wrote %d tasks", n)
	}
	var after string
	fx.QueryRow(t, `SELECT updated_at::text FROM chat_session WHERE id=$1`, session).Scan(&after)
	if after != sessionUpdatedAt {
		t.Fatalf("refused draft send touched session timestamp")
	}
}

func TestAgentDraftAdmission_ChatTransactionRefusalHasReason(t *testing.T) {
	fx, request := agentDraftFixture(t)
	runtime := fx.Runtime(t, "Chat race runtime")
	agent := fx.Agent(t, "Chat race agent", runtime)
	session := fx.ChatSession(t, agent, testutil.Cols{"explicitly_created_at": testutil.Raw("now()")})
	h := *testHandler
	svc := service.NewTaskService(h.Queries, testPool, h.Hub, h.Bus)
	h.TaskService = svc
	changed := false
	svc.TxStarter = privacyBeginHook(func(ctx context.Context) (pgx.Tx, error) {
		if !changed {
			changed = true
			fx.Exec(t, `UPDATE agent SET runtime_id=NULL WHERE id=$1`, agent)
		}
		return testPool.Begin(ctx)
	})
	req := newRequestAs(fx.UserID, "POST", "/api/chat/sessions/"+session+"/messages", map[string]any{"content": "must not execute"})
	req = testutil.WithURLParams(req.WithContext(request(nil).Context()), "sessionId", session)
	var problem struct {
		ReasonCode string `json:"reason_code"`
	}
	testutil.Call(t, h.SendChatMessage, req).Want(409).JSON(&problem)
	if problem.ReasonCode != "agent_runtime_required" {
		t.Fatalf("transaction refusal reason=%q", problem.ReasonCode)
	}
	if !changed {
		t.Fatal("test did not reach post-preflight transaction")
	}
	if n := fx.Count(t, `SELECT count(*) FROM agent_task_queue WHERE agent_id=$1`, agent); n != 0 {
		t.Fatalf("race refusal wrote %d tasks", n)
	}
	if n := fx.Count(t, `SELECT count(*) FROM chat_message WHERE chat_session_id=$1`, session); n != 0 {
		t.Fatalf("race refusal wrote %d messages", n)
	}
}

func TestAgentDraftAdmission_ChatInvokeRevokedBeforeTransaction(t *testing.T) {
	fx, request := agentDraftFixture(t)
	owner := dbfx.User(t, "Agent owner", uuid.NewString()+"@multica.test")
	dbfx.Member(t, fx.WorkspaceID, owner, "member")
	runtime := fx.Runtime(t, "Shared chat runtime", testutil.Cols{"owner_id": owner, "visibility": "public"})
	agent := fx.Agent(t, "Shared chat agent", runtime, testutil.Cols{"owner_id": owner, "permission_mode": "public_to", "visibility": "workspace"})
	fx.InsertNoID(t, "agent_invocation_target", testutil.Cols{
		"agent_id": agent, "target_type": "workspace", "target_id": fx.WorkspaceID, "created_by": owner,
	}, "agent_id=$1", agent)
	session := fx.ChatSession(t, agent, testutil.Cols{"explicitly_created_at": testutil.Raw("now()")})
	fx.Cleanup(t, `DELETE FROM agent_task_queue WHERE agent_id=$1`, agent)
	fx.Cleanup(t, `DELETE FROM chat_message WHERE chat_session_id=$1`, session)
	h := *testHandler
	svc := service.NewTaskService(h.Queries, testPool, h.Hub, h.Bus)
	h.TaskService = svc
	changed := false
	svc.TxStarter = privacyBeginHook(func(ctx context.Context) (pgx.Tx, error) {
		changed = true
		fx.Exec(t, `UPDATE agent SET permission_mode='private', visibility='private' WHERE id=$1`, agent)
		return testPool.Begin(ctx)
	})
	req := newRequestAs(fx.UserID, "POST", "/api/chat/sessions/"+session+"/messages", map[string]any{"content": "must not execute"})
	req = testutil.WithURLParams(req.WithContext(request(nil).Context()), "sessionId", session)
	response := testutil.Call(t, h.SendChatMessage, req)
	if !changed {
		t.Fatal("test did not reach the transaction after an allowed invoke preflight")
	}
	response.Want(403)
	if n := fx.Count(t, `SELECT count(*) FROM agent_task_queue WHERE agent_id=$1`, agent); n != 0 {
		t.Fatalf("revoked invoke still created %d tasks", n)
	}
	if n := fx.Count(t, `SELECT count(*) FROM chat_message WHERE chat_session_id=$1`, session); n != 0 {
		t.Fatalf("revoked invoke still wrote %d messages", n)
	}
}
