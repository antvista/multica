package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/testutil"
)

func taskVersionEndpoint(t *testing.T, prepare bool) http.HandlerFunc {
	t.Helper()
	if prepare {
		h, ok := any(testHandler).(interface {
			ReportTaskSkillBundlesPrepared(http.ResponseWriter, *http.Request)
		})
		if !ok {
			t.Fatal("skill preparation endpoint missing")
		}
		return h.ReportTaskSkillBundlesPrepared
	}
	h, ok := any(testHandler).(interface {
		GetTaskSkillVersions(http.ResponseWriter, *http.Request)
	})
	if !ok {
		t.Fatal("task skill version endpoint missing")
	}
	return h.GetTaskSkillVersions
}

func TestTaskSkillVersionsPreparationIsClaimBoundAndSurvivesTermination(t *testing.T) {
	ctx := context.Background()
	runtimeID, taskID, _ := resolveScopeFixture(t, ctx, "skill-version-task")
	task, err := testHandler.Queries.GetAgentTask(ctx, parseUUID(taskID))
	if err != nil {
		t.Fatal(err)
	}
	bundles, _ := service.BuildAgentSkillBundles([]service.AgentSkillData{{ID: "skill-one", Source: "workspace", Name: "Published rules", Content: "rules", VersionID: "version-one", Version: 1}})
	encoded, _ := json.Marshal(bundles)
	dbfx.InsertNoID(t, "task_skill_selection", testutil.Cols{"task_id": taskID, "workspace_id": testWorkspaceID, "bundles": encoded}, "task_id=$1", taskID)
	dbfx.Cleanup(t, "DELETE FROM task_skill_preparation WHERE task_id=$1", taskID)
	body := map[string]any{"attempt": task.Attempt, "dispatched_at": task.DispatchedAt.Time.Format(time.RFC3339Nano), "skills": []service.SkillPreparationRef{{ID: bundles[0].ID, Source: bundles[0].Source, VersionID: bundles[0].VersionID, Hash: bundles[0].Hash}}}
	call := func(data any, want int) {
		t.Helper()
		req := withURLParams(newOwnerDaemonRequest(http.MethodPost, "/", data), "runtimeId", runtimeID, "taskId", taskID)
		testutil.Call(t, taskVersionEndpoint(t, true), req).Want(want)
	}
	stale := map[string]any{"attempt": task.Attempt, "dispatched_at": "2020-01-01T00:00:00Z", "skills": body["skills"]}
	req := withURLParams(newOwnerDaemonRequest(http.MethodPost, "/", stale), "runtimeId", runtimeID, "taskId", taskID)
	w := httptest.NewRecorder()
	taskVersionEndpoint(t, true)(w, req)
	if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "skill_preparation_stale_claim") {
		t.Fatalf("wrong stale response %d %s", w.Code, w.Body.String())
	}
	call(body, http.StatusNoContent)
	call(body, http.StatusNoContent)
	var n int
	dbfx.QueryRow(t, "SELECT count(*) FROM task_skill_preparation WHERE task_id=$1", taskID).Scan(&n)
	if n != 1 {
		t.Fatal("preparation replay duplicated")
	}
	dbfx.Exec(t, "UPDATE agent_task_queue SET status='failed',completed_at=now() WHERE id=$1", taskID)
	read := withURLParams(newRequest(http.MethodGet, "/", nil), "taskId", taskID)
	var history struct {
		Skills []struct {
			VersionID string `json:"version_id"`
			Status    string `json:"status"`
		} `json:"skills"`
	}
	testutil.Call(t, middleware.RequireWorkspaceMember(testHandler.Queries)(taskVersionEndpoint(t, false)).ServeHTTP, read).Want(http.StatusOK).JSON(&history)
	if len(history.Skills) != 1 || history.Skills[0].Status != "prepared" || history.Skills[0].VersionID != "version-one" {
		t.Fatalf("lost task history %+v", history)
	}
}

func TestTaskSkillVersionsOldRuntimePreparationIsStale(t *testing.T) {
	ctx := context.Background()
	runtimeID, taskID, _ := resolveScopeFixture(t, ctx, "skill-version-old-runtime")
	task, err := testHandler.Queries.GetAgentTask(ctx, parseUUID(taskID))
	if err != nil {
		t.Fatal(err)
	}
	replacement := createClaimReclaimRuntime(t, ctx, "skill-version-new-runtime")
	dbfx.Exec(t, "UPDATE agent_task_queue SET runtime_id=$2 WHERE id=$1", taskID, replacement)
	req := withURLParams(newOwnerDaemonRequest(http.MethodPost, "/", map[string]any{"attempt": task.Attempt, "dispatched_at": task.DispatchedAt.Time.Format(time.RFC3339Nano), "skills": []any{}}), "runtimeId", runtimeID, "taskId", taskID)
	w := httptest.NewRecorder()
	taskVersionEndpoint(t, true)(w, req)
	if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "skill_preparation_stale_claim") {
		t.Fatalf("old runtime was not discarded: %d %s", w.Code, w.Body.String())
	}
	current, err := testHandler.Queries.GetAgentTask(ctx, parseUUID(taskID))
	if err != nil || current.RuntimeID != parseUUID(replacement) || current.Status != "dispatched" {
		t.Fatal("replacement claim changed")
	}
}

func TestTaskSkillVersionsEmptyHistoryDoesNotInventVersion(t *testing.T) {
	runtimeID, taskID, _ := resolveScopeFixture(t, context.Background(), "skill-version-empty")
	_ = runtimeID
	req := withURLParams(newRequest(http.MethodGet, "/", nil), "taskId", taskID)
	var result struct {
		Skills   []any   `json:"skills"`
		Selected *string `json:"selection_created_at"`
	}
	testutil.Call(t, middleware.RequireWorkspaceMember(testHandler.Queries)(taskVersionEndpoint(t, false)).ServeHTTP, req).Want(http.StatusOK).JSON(&result)
	if len(result.Skills) != 0 || result.Selected != nil {
		t.Fatal("invented historical skill versions")
	}
}
