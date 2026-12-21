package handler

import (
	"context"
	"net/http"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestTaskSkillPreparationRequiresClaimAttemptAndExplicitSkills(t *testing.T) {
	if testHandler == nil {
		t.Skip("database unavailable")
	}
	runtimeID, taskID, _ := resolveScopeFixture(t, context.Background(), "required prepared input")
	task, err := testHandler.Queries.GetAgentTask(context.Background(), parseUUID(taskID))
	if err != nil {
		t.Fatal(err)
	}
	dbfx.InsertNoID(t, "task_skill_selection", testutil.Cols{"task_id": taskID, "workspace_id": testWorkspaceID, "bundles": testutil.Raw("'[]'::jsonb")}, "task_id=$1", taskID)
	dbfx.Cleanup(t, "DELETE FROM task_skill_preparation WHERE task_id=$1", taskID)
	for _, body := range []map[string]any{
		{"dispatched_at": task.DispatchedAt.Time.Format(time.RFC3339Nano), "skills": []any{}},
		{"attempt": task.Attempt, "dispatched_at": task.DispatchedAt.Time.Format(time.RFC3339Nano)},
	} {
		req := withURLParams(newOwnerDaemonRequest(http.MethodPost, "/prepared", body), "runtimeId", runtimeID, "taskId", taskID)
		testutil.Call(t, testHandler.ReportTaskSkillBundlesPrepared, req).Want(http.StatusBadRequest)
	}
}
