package handler

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/service"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func preciseTimestampPtr(t pgtype.Timestamptz) *string {
	if !t.Valid {
		return nil
	}
	value := t.Time.UTC().Format(time.RFC3339Nano)
	return &value
}

func (h *Handler) ReportTaskSkillBundlesPrepared(w http.ResponseWriter, r *http.Request) {
	runtime, ok := h.requireDaemonRuntimeAccess(w, r, chi.URLParam(r, "runtimeId"))
	if !ok {
		return
	}
	task, workspaceID, ok := h.requireDaemonTaskAccessWithWorkspace(w, r, chi.URLParam(r, "taskId"))
	if !ok {
		return
	}
	if workspaceID != uuidToString(runtime.WorkspaceID) {
		writeError(w, 404, "task not found")
		return
	}
	var req struct {
		Attempt      *int32                        `json:"attempt"`
		DispatchedAt string                        `json:"dispatched_at"`
		Skills       []service.SkillPreparationRef `json:"skills"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, 400, "invalid request body")
		return
	}
	if req.Attempt == nil || *req.Attempt < 0 || req.Skills == nil {
		writeError(w, 400, "attempt and skills are required")
		return
	}
	dispatched, err := time.Parse(time.RFC3339Nano, req.DispatchedAt)
	if err != nil {
		writeError(w, 400, "invalid dispatched_at")
		return
	}
	tx, err := h.TxStarter.Begin(r.Context())
	if err != nil {
		writeError(w, 500, "failed to start transaction")
		return
	}
	defer tx.Rollback(r.Context())
	q := h.Queries.WithTx(tx)
	task, err = q.LockTaskForSkillSelection(r.Context(), task.ID)
	if err != nil {
		writeError(w, 404, "task not found")
		return
	}
	if task.RuntimeID != runtime.ID || task.Attempt != *req.Attempt || !task.DispatchedAt.Valid || !task.DispatchedAt.Time.Equal(dispatched) || (task.Status != "dispatched" && task.Status != "waiting_local_directory" && task.Status != "running") {
		writeJSON(w, 409, map[string]any{"error": "skill preparation claim is stale", "code": "skill_preparation_stale_claim"})
		return
	}
	selection, err := q.GetTaskSkillSelection(r.Context(), task.ID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, 409, "task has no frozen skill selection")
		} else {
			writeError(w, 500, "failed to load skill selection")
		}
		return
	}
	if selection.WorkspaceID != runtime.WorkspaceID {
		writeError(w, 404, "task not found")
		return
	}
	var bundles []service.AgentSkillData
	if err = json.Unmarshal(selection.Bundles, &bundles); err != nil {
		writeError(w, 500, "invalid task skill selection")
		return
	}
	canonical, err := service.CanonicalSkillPreparation(bundles, req.Skills)
	if err != nil {
		writeJSON(w, 409, map[string]any{"error": err.Error(), "code": "skill_preparation_mismatch"})
		return
	}
	existing, err := q.GetTaskSkillPreparation(r.Context(), db.GetTaskSkillPreparationParams{TaskID: task.ID, Attempt: *req.Attempt, DispatchedAt: task.DispatchedAt})
	if err == nil {
		var refs []service.SkillPreparationRef
		if err = json.Unmarshal(existing.Bundles, &refs); err != nil {
			writeError(w, 500, "invalid skill preparation")
			return
		}
		previous, err := service.CanonicalSkillPreparation(bundles, refs)
		if err != nil || !bytes.Equal(previous, canonical) {
			writeJSON(w, 409, map[string]any{"error": "skill preparation report conflicts with prior report", "code": "skill_preparation_conflict"})
			return
		}
		w.WriteHeader(204)
		return
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		writeError(w, 500, "failed to load skill preparation")
		return
	}
	if err = q.CreateTaskSkillPreparation(r.Context(), db.CreateTaskSkillPreparationParams{TaskID: task.ID, WorkspaceID: runtime.WorkspaceID, Attempt: *req.Attempt, DispatchedAt: task.DispatchedAt, Bundles: canonical}); err != nil {
		writeError(w, 500, "failed to save skill preparation")
		return
	}
	if err = tx.Commit(r.Context()); err != nil {
		writeError(w, 500, "failed to commit skill preparation")
		return
	}
	w.WriteHeader(204)
}

type taskSkillVersionResponse struct {
	ID          string  `json:"id"`
	Name        string  `json:"name"`
	Source      string  `json:"source"`
	VersionID   *string `json:"version_id"`
	Version     *int32  `json:"version"`
	ContentHash string  `json:"content_hash"`
	Status      string  `json:"status"`
	PreparedAt  *string `json:"prepared_at"`
}

type taskSkillPreparationResponse struct {
	Attempt      int32   `json:"attempt"`
	DispatchedAt *string `json:"dispatched_at"`
	PreparedAt   *string `json:"prepared_at"`
}

func (h *Handler) GetTaskSkillVersions(w http.ResponseWriter, r *http.Request) {
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "taskId"), "task_id")
	if !ok {
		return
	}
	task, err := h.Queries.GetAgentTask(r.Context(), id)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, 404, "task not found")
		} else {
			writeError(w, 500, "failed to load task")
		}
		return
	}
	scope, err := h.TaskService.ResolveTaskScopeChecked(r.Context(), task)
	if err != nil {
		writeError(w, 500, "failed to load task scope")
		return
	}
	if scope.WorkspaceID == "" || scope.WorkspaceID != middleware.WorkspaceIDFromContext(r.Context()) || (task.ChatSessionID.Valid && (scope.ChatSessionOwnerID == "" || scope.ChatSessionOwnerID != requestUserID(r))) {
		writeError(w, 404, "task not found")
		return
	}
	skills := []taskSkillVersionResponse{}
	preparations := []taskSkillPreparationResponse{}
	response := map[string]any{"supported": true, "selection_created_at": nil, "skills": skills, "preparations": preparations}
	selection, err := h.Queries.GetTaskSkillSelection(r.Context(), task.ID)
	if errors.Is(err, pgx.ErrNoRows) {
		writeJSON(w, 200, response)
		return
	}
	if err != nil {
		writeError(w, 500, "failed to read task skill selection")
		return
	}
	if uuidToString(selection.WorkspaceID) != scope.WorkspaceID {
		writeError(w, 404, "task not found")
		return
	}
	var bundles []service.AgentSkillData
	if err = json.Unmarshal(selection.Bundles, &bundles); err != nil {
		writeError(w, 500, "invalid task skill selection")
		return
	}
	records, err := h.Queries.ListTaskSkillPreparations(r.Context(), task.ID)
	if err != nil {
		writeError(w, 500, "failed to read skill preparation history")
		return
	}
	var preparedAt *string
	for _, record := range records {
		preparations = append(preparations, taskSkillPreparationResponse{Attempt: record.Attempt, DispatchedAt: preciseTimestampPtr(record.DispatchedAt), PreparedAt: preciseTimestampPtr(record.PreparedAt)})
		if record.Attempt == task.Attempt && task.DispatchedAt.Valid && record.DispatchedAt.Time.Equal(task.DispatchedAt.Time) {
			preparedAt = preciseTimestampPtr(record.PreparedAt)
		}
	}
	status := "unverified"
	if preparedAt != nil {
		status = "prepared"
	} else if task.Status == "queued" || task.Status == "deferred" {
		status = "selected"
	}
	for _, bundle := range bundles {
		value := taskSkillVersionResponse{ID: bundle.ID, Name: bundle.Name, Source: bundle.Source, ContentHash: bundle.Hash, Status: status, PreparedAt: preparedAt}
		if bundle.VersionID != "" {
			id := bundle.VersionID
			version := bundle.Version
			value.VersionID = &id
			value.Version = &version
		}
		skills = append(skills, value)
	}
	response["selection_created_at"] = preciseTimestampPtr(selection.CreatedAt)
	response["skills"] = skills
	response["preparations"] = preparations
	writeJSON(w, 200, response)
}
