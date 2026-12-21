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

func TestTaskSkillVersions_ClaimFreezesAndResolveSurvivesDraftAndUnbind(t *testing.T) {
	if testHandler == nil {
		t.Skip("database unavailable")
	}
	runtimeID, taskID, skills := resolveScopeFixture(t, context.Background(), "frozen-"+uuid.NewString(), "managed-"+uuid.NewString())
	skill, err := testHandler.Queries.GetSkill(context.Background(), parseUUID(skills[0]))
	if err != nil {
		t.Fatal(err)
	}
	version := publishVersionForTest(t, skills[0], uuid.NewString(), skill.UpdatedAt.Time.Format(time.RFC3339Nano), 201)
	dbfx.Exec(t, `UPDATE agent_task_queue SET status='queued',dispatched_at=NULL WHERE id=$1`, taskID)
	t.Cleanup(func() {
		dbfx.Exec(t, `DELETE FROM task_skill_preparation WHERE task_id=$1`, taskID)
		dbfx.Exec(t, `DELETE FROM task_skill_selection WHERE task_id=$1`, taskID)
		dbfx.Exec(t, `DELETE FROM skill_version WHERE skill_id=$1`, skills[0])
	})
	task, err := testHandler.Queries.GetAgentTask(context.Background(), parseUUID(taskID))
	if err != nil {
		t.Fatal(err)
	}
	claimed, err := testHandler.TaskService.ClaimTask(context.Background(), task.AgentID)
	if err != nil || claimed == nil {
		t.Fatalf("claim: task=%+v error=%v", claimed, err)
	}
	bundles, refs, err := testHandler.TaskService.LoadAgentSkillBundles(context.Background(), task.AgentID, "", false)
	if err != nil {
		t.Fatal(err)
	}
	_ = bundles
	var ref service.AgentSkillRefData
	for _, r := range refs {
		if r.ID == skills[0] {
			ref = r
		}
	}
	if ref.VersionID != version["id"] {
		t.Fatalf("published version not used: %+v", ref)
	}
	dbfx.Exec(t, `UPDATE skill SET content='new unpublished content',updated_at=now() WHERE id=$1`, skills[0])
	dbfx.Exec(t, `DELETE FROM agent_skill WHERE skill_id=$1`, skills[0])
	var response struct {
		Bundles []service.AgentSkillData `json:"bundles"`
	}
	resolveBundles(t, testHandler, runtimeID, taskID, resolveSkillBundleRef{ID: ref.ID, Source: ref.Source, Hash: ref.Hash}).Want(http.StatusOK).JSON(&response)
	if len(response.Bundles) != 1 || response.Bundles[0].Content != skill.Content || response.Bundles[0].VersionID != ref.VersionID {
		t.Fatalf("selection drifted: %+v", response)
	}
	resolveBundles(t, testHandler, runtimeID, taskID, resolveSkillBundleRef{ID: ref.ID, Source: ref.Source, Hash: "sha256:wrong"}).Want(http.StatusConflict)
	dbfx.Exec(t, `UPDATE agent_task_queue SET status='queued',attempt=attempt+1,dispatched_at=NULL WHERE id=$1`, taskID)
	claimed, err = testHandler.TaskService.ClaimTask(context.Background(), task.AgentID)
	if err != nil || claimed == nil {
		t.Fatalf("retry claim: %+v %v", claimed, err)
	}
	resolveBundles(t, testHandler, runtimeID, taskID, resolveSkillBundleRef{ID: ref.ID, Source: ref.Source, Hash: ref.Hash}).Want(http.StatusOK).JSON(&response)
	if response.Bundles[0].VersionID != ref.VersionID {
		t.Fatal("retry selected a new version")
	}
	readHandler, ok := any(testHandler).(interface {
		GetTaskSkillVersions(http.ResponseWriter, *http.Request)
	})
	if !ok {
		t.Fatal("task skill version history not implemented")
	}
	read := func() map[string]any {
		req := withURLParams(newRequest(http.MethodGet, "/versions", nil), "taskId", taskID)
		req = req.WithContext(middleware.SetMemberContext(req.Context(), testWorkspaceID, db.Member{}))
		var data map[string]any
		testutil.Call(t, readHandler.GetTaskSkillVersions, req).Want(200).JSON(&data)
		return data
	}
	before := read()
	if before["skills"].([]any)[0].(map[string]any)["status"] != "unverified" {
		t.Fatalf("old daemon falsely prepared: %+v", before)
	}
	prepareHandler, ok := any(testHandler).(interface {
		ReportTaskSkillBundlesPrepared(http.ResponseWriter, *http.Request)
	})
	if !ok {
		t.Fatal("skill preparation not implemented")
	}
	frozen, _, err := testHandler.TaskService.FrozenTaskSkillBundles(context.Background(), claimed.ID)
	if err != nil {
		t.Fatal(err)
	}
	reported := []service.SkillPreparationRef{}
	for _, b := range frozen {
		reported = append(reported, service.SkillPreparationRef{ID: b.ID, Source: b.Source, Hash: b.Hash, VersionID: b.VersionID})
	}
	report := func(attempt int32, dispatch string, refs []service.SkillPreparationRef, status int) {
		req := withURLParams(newOwnerDaemonRequest(http.MethodPost, "/prepared", map[string]any{"attempt": attempt, "dispatched_at": dispatch, "skills": refs}), "runtimeId", runtimeID, "taskId", taskID)
		testutil.Call(t, prepareHandler.ReportTaskSkillBundlesPrepared, req).Want(status)
	}
	dispatch := claimed.DispatchedAt.Time.Format(time.RFC3339Nano)
	report(claimed.Attempt-1, dispatch, reported, 409)
	report(claimed.Attempt, dispatch, reported, 204)
	report(claimed.Attempt, dispatch, reported, 204)
	wrong := append([]service.SkillPreparationRef{}, reported...)
	wrong[0].Hash = "wrong"
	report(claimed.Attempt, dispatch, wrong, 409)
	dbfx.Exec(t, `UPDATE agent_task_queue SET status='completed',result='{"summary":"done"}' WHERE id=$1`, taskID)
	after := read()
	if after["skills"].([]any)[0].(map[string]any)["status"] != "prepared" || len(after["preparations"].([]any)) != 1 {
		t.Fatalf("preparation evidence was lost: %+v", after)
	}
	childID := dbfx.Task(t, uuidToString(task.AgentID), testutil.Cols{"runtime_id": runtimeID, "issue_id": uuidToString(task.IssueID), "retry_of_task_id": taskID})
	t.Cleanup(func() { dbfx.Exec(t, `DELETE FROM task_skill_selection WHERE task_id=$1`, childID) })
	child, err := testHandler.TaskService.ClaimTask(context.Background(), task.AgentID)
	if err != nil || child == nil || uuidToString(child.ID) != childID {
		t.Fatalf("retry child claim: %+v %v", child, err)
	}
	childBundles, childFrozen, err := testHandler.TaskService.FrozenTaskSkillBundles(context.Background(), child.ID)
	if err != nil || !childFrozen || len(childBundles) != len(frozen) || childBundles[0].VersionID != frozen[0].VersionID {
		t.Fatalf("retry child did not inherit selection: %+v %v", childBundles, err)
	}
	testutil.Call(t, testHandler.GetSkill, withURLParams(newRequest(http.MethodGet, "/skills/"+skills[0], nil), "id", skills[0])).Want(http.StatusOK)
}
