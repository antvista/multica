package handler

import (
	"context"
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func versionScopeSkill(t *testing.T, wsID string) (string, string) {
	t.Helper()
	id := dbfx.Insert(t, "skill", testutil.Cols{"workspace_id": wsID, "name": "scope-" + uuid.NewString(), "content": "snapshot", "created_by": testUserID})
	skill, err := testHandler.Queries.GetSkill(context.Background(), parseUUID(id))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { dbfx.Exec(t, `DELETE FROM skill_version WHERE skill_id=$1`, id) })
	return id, skill.UpdatedAt.Time.Format(time.RFC3339Nano)
}

func TestSkillVersions_SourceIsObjectOrNull(t *testing.T) {
	if testHandler == nil {
		t.Skip("database unavailable")
	}
	id, updated := versionScopeSkill(t, testWorkspaceID)
	dbfx.Exec(t, `UPDATE skill SET config='{"origin":123}' WHERE id=$1`, id)
	version := publishVersionForTest(t, id, uuid.NewString(), updated, 201)
	if version["source"] != nil {
		t.Fatalf("non-object provenance leaked into source: %+v", version["source"])
	}
}

func TestSkillVersions_CrossSkillAndWorkspacePinsRejected(t *testing.T) {
	if testHandler == nil {
		t.Skip("database unavailable")
	}
	first, updated := versionScopeSkill(t, testWorkspaceID)
	v1 := publishVersionForTest(t, first, uuid.NewString(), updated, 201)
	var metadata SkillWithFileMetadataResponse
	metadataReq := withURLParams(newRequest(http.MethodGet, "/skill?include=metadata", nil), "id", first)
	testutil.Call(t, testHandler.GetSkill, metadataReq).Want(200).JSON(&metadata)
	if !metadata.VersioningEnabled || metadata.PublishedVersionID == nil || *metadata.PublishedVersionID != v1["id"] {
		t.Fatal("metadata shape lost published selection")
	}
	second, updated := versionScopeSkill(t, testWorkspaceID)
	v2 := publishVersionForTest(t, second, uuid.NewString(), updated, 201)
	agentID := dbfx.Agent(t, "scoped pin", testRuntimeID)
	dbfx.InsertNoID(t, "agent_skill", testutil.Cols{"agent_id": agentID, "skill_id": first}, "agent_id=$1 AND skill_id=$2", agentID, first)
	pin := func(skillID string, v any, status int) {
		req := withURLParams(newRequest(http.MethodPut, "/version", map[string]any{"version_id": v}), "id", agentID, "skillId", skillID)
		testutil.Call(t, testHandler.SetAgentSkillVersion, req).Want(status)
	}
	pin(first, v2["id"], 404)
	pin(first, v1["id"], 204)
	pin(first, nil, 204)
	var pinned *string
	dbfx.QueryRow(t, `SELECT pinned_version_id::text FROM agent_skill WHERE agent_id=$1 AND skill_id=$2`, agentID, first).Scan(&pinned)
	if pinned != nil {
		t.Fatal("null did not clear pin")
	}
	foreignWS := dbfx.Workspace(t, "Foreign version workspace", "foreign-"+uuid.NewString())
	foreignID, foreignUpdated := versionScopeSkill(t, foreignWS)
	publishVersionForTest(t, foreignID, uuid.NewString(), foreignUpdated, 404)
	pin(foreignID, v1["id"], 404)
	req := withURLParams(newRequest(http.MethodPost, "/pointer", map[string]any{"version_id": v2["id"]}), "id", first)
	testutil.Call(t, testHandler.SetPublishedSkillVersion, req).Want(404)
}

func TestTaskSkillVersions_DeletedSourceStillResolvableAndWorkspaceCleanup(t *testing.T) {
	if testHandler == nil {
		t.Skip("database unavailable")
	}
	runtimeID, taskID, skills := resolveScopeFixture(t, context.Background(), "deleted-"+uuid.NewString(), "deleted-managed-"+uuid.NewString())
	id := skills[0]
	skill, err := testHandler.Queries.GetSkill(context.Background(), parseUUID(id))
	if err != nil {
		t.Fatal(err)
	}
	publishVersionForTest(t, id, uuid.NewString(), skill.UpdatedAt.Time.Format(time.RFC3339Nano), 201)
	dbfx.Exec(t, `UPDATE agent_task_queue SET status='queued',dispatched_at=NULL WHERE id=$1`, taskID)
	task, err := testHandler.Queries.GetAgentTask(context.Background(), parseUUID(taskID))
	if err != nil {
		t.Fatal(err)
	}
	claimed, err := testHandler.TaskService.ClaimTask(context.Background(), task.AgentID)
	if err != nil || claimed == nil {
		t.Fatalf("claim %v %v", claimed, err)
	}
	t.Cleanup(func() {
		dbfx.Exec(t, `DELETE FROM task_skill_preparation WHERE task_id=$1`, taskID)
		dbfx.Exec(t, `DELETE FROM task_skill_selection WHERE task_id=$1`, taskID)
		dbfx.Exec(t, `DELETE FROM skill_version WHERE skill_id=$1`, id)
	})
	frozen, _, err := testHandler.TaskService.FrozenTaskSkillBundles(context.Background(), claimed.ID)
	if err != nil {
		t.Fatal(err)
	}
	req := withURLParams(newRequest(http.MethodDelete, "/skill", nil), "id", id)
	testutil.Call(t, testHandler.DeleteSkill, req).Want(204)
	var count int
	dbfx.QueryRow(t, `SELECT count(*) FROM skill_version WHERE skill_id=$1`, id).Scan(&count)
	if count != 0 {
		t.Fatal("skill deletion leaked versions")
	}
	var bundle service.AgentSkillData
	for _, b := range frozen {
		if b.ID == id {
			bundle = b
		}
	}
	resolveBundles(t, testHandler, runtimeID, taskID, resolveSkillBundleRef{ID: bundle.ID, Source: bundle.Source, Hash: bundle.Hash}).Want(200)
	tx, err := testPool.Begin(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(context.Background())
	q := testHandler.Queries.WithTx(tx)
	if err = deleteWorkspaceTasks(context.Background(), q, parseUUID(testWorkspaceID)); err != nil {
		t.Fatal(err)
	}
	if _, err = q.GetTaskSkillSelection(context.Background(), parseUUID(taskID)); err == nil {
		t.Fatal("task deletion leaked frozen selection")
	}
}

func TestTaskSkillVersions_EmptyLegacyAndChatPrivacy(t *testing.T) {
	if testHandler == nil {
		t.Skip("database unavailable")
	}
	fixture := seedChatTaskPrivacy(t)
	req := withURLParams(newRequestAs(testUserID, http.MethodGet, "/versions", nil), "taskId", fixture.chatTaskID)
	req = req.WithContext(middleware.SetMemberContext(req.Context(), testWorkspaceID, db.Member{}))
	testutil.Call(t, testHandler.GetTaskSkillVersions, req).Want(404)
	req = withURLParams(newRequestAs(fixture.ownerID, http.MethodGet, "/versions", nil), "taskId", fixture.chatTaskID)
	req = req.WithContext(middleware.SetMemberContext(req.Context(), testWorkspaceID, db.Member{}))
	var response map[string]any
	testutil.Call(t, testHandler.GetTaskSkillVersions, req).Want(200).JSON(&response)
	if response["supported"] != true || response["selection_created_at"] != nil || len(response["skills"].([]any)) != 0 {
		t.Fatalf("legacy task fabricated selection: %+v", response)
	}
}
