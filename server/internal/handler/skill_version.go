package handler

import (
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/service"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type skillVersionSnapshot struct {
	Name        string                       `json:"name"`
	Description string                       `json:"description"`
	Content     string                       `json:"content"`
	Files       []service.AgentSkillFileData `json:"files"`
	Config      any                          `json:"config"`
	Source      any                          `json:"source"`
}

type SkillVersionResponse struct {
	ID          string                       `json:"id"`
	SkillID     string                       `json:"skill_id"`
	Version     int32                        `json:"version"`
	Name        string                       `json:"name"`
	Description string                       `json:"description"`
	Content     string                       `json:"content"`
	Files       []service.AgentSkillFileData `json:"files"`
	ContentHash string                       `json:"content_hash"`
	PublishedBy string                       `json:"published_by"`
	PublishedAt string                       `json:"published_at"`
	Source      any                          `json:"source"`
}

func skillVersionToResponse(v db.SkillVersion) (SkillVersionResponse, error) {
	var snapshot skillVersionSnapshot
	if err := json.Unmarshal(v.Snapshot, &snapshot); err != nil {
		return SkillVersionResponse{}, err
	}
	return SkillVersionResponse{ID: uuidToString(v.ID), SkillID: uuidToString(v.SkillID), Version: v.Version, Name: snapshot.Name, Description: snapshot.Description, Content: snapshot.Content, Files: snapshot.Files, ContentHash: v.ContentHash, PublishedBy: uuidToString(v.PublishedBy), PublishedAt: timestampToString(v.PublishedAt), Source: snapshot.Source}, nil
}

func (h *Handler) ListSkillVersions(w http.ResponseWriter, r *http.Request) {
	skill, ok := h.loadSkillForUser(w, r, chi.URLParam(r, "id"))
	if !ok {
		return
	}
	versions, err := h.Queries.ListSkillVersions(r.Context(), db.ListSkillVersionsParams{SkillID: skill.ID, WorkspaceID: skill.WorkspaceID})
	if err != nil {
		writeError(w, 500, "failed to list skill versions")
		return
	}
	response := make([]SkillVersionResponse, 0, len(versions))
	for _, version := range versions {
		v, err := skillVersionToResponse(version)
		if err != nil {
			writeError(w, 500, "invalid skill version snapshot")
			return
		}
		response = append(response, v)
	}
	writeJSON(w, 200, map[string]any{"versions": response, "published_version_id": uuidToPtr(skill.PublishedVersionID), "versioning_enabled": skill.VersioningEnabled})
}

func (h *Handler) PublishSkillVersion(w http.ResponseWriter, r *http.Request) {
	skill, ok := h.loadSkillForUser(w, r, chi.URLParam(r, "id"))
	if !ok {
		return
	}
	if !h.canManageSkill(w, r, skill) {
		return
	}
	var req struct {
		RequestID         string `json:"request_id"`
		ExpectedUpdatedAt string `json:"expected_updated_at"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, 400, "invalid request body")
		return
	}
	requestID, ok := parseUUIDOrBadRequest(w, req.RequestID, "request_id")
	if !ok {
		return
	}
	expected, err := time.Parse(time.RFC3339Nano, req.ExpectedUpdatedAt)
	if err != nil {
		writeError(w, 400, "invalid expected_updated_at")
		return
	}
	tx, err := h.TxStarter.Begin(r.Context())
	if err != nil {
		writeError(w, 500, "failed to start transaction")
		return
	}
	defer tx.Rollback(r.Context())
	q := h.Queries.WithTx(tx)
	skill, err = q.LockSkillForVersion(r.Context(), db.LockSkillForVersionParams{ID: skill.ID, WorkspaceID: skill.WorkspaceID})
	if err != nil {
		writeError(w, 404, "skill not found")
		return
	}
	existing, err := q.GetSkillVersionByRequest(r.Context(), db.GetSkillVersionByRequestParams{SkillID: skill.ID, RequestID: requestID, WorkspaceID: skill.WorkspaceID})
	if err == nil {
		if !existing.ExpectedUpdatedAt.Time.Equal(expected) {
			writeError(w, 409, "request_id was already used with a different payload")
			return
		}
		response, err := skillVersionToResponse(existing)
		if err != nil {
			writeError(w, 500, "invalid skill version snapshot")
			return
		}
		writeJSON(w, http.StatusCreated, response)
		return
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		writeError(w, 500, "failed to check publish request")
		return
	}
	if !skill.UpdatedAt.Time.Equal(expected) {
		writeError(w, 409, "skill draft has changed")
		return
	}
	files, err := q.ListSkillFiles(r.Context(), skill.ID)
	if err != nil {
		writeError(w, 500, "failed to read skill files")
		return
	}
	snapshot := skillVersionSnapshot{Name: skill.Name, Description: skill.Description, Content: skill.Content, Files: make([]service.AgentSkillFileData, 0, len(files)), Config: decodeSkillConfig(skill.Config)}
	if config, ok := snapshot.Config.(map[string]any); ok {
		if origin, ok := config["origin"].(map[string]any); ok {
			snapshot.Source = origin
		}
	}
	for _, file := range files {
		snapshot.Files = append(snapshot.Files, service.AgentSkillFileData{Path: file.Path, Content: file.Content})
	}
	encoded, err := json.Marshal(snapshot)
	if err != nil {
		writeError(w, 500, "failed to encode skill version")
		return
	}
	bundles, _ := service.BuildAgentSkillBundles([]service.AgentSkillData{{ID: uuidToString(skill.ID), Name: skill.Name, Description: skill.Description, Content: skill.Content, Files: snapshot.Files}})
	version, err := q.CreateSkillVersion(r.Context(), db.CreateSkillVersionParams{WorkspaceID: skill.WorkspaceID, SkillID: skill.ID, RequestID: requestID, ExpectedUpdatedAt: pgtype.Timestamptz{Time: expected, Valid: true}, Snapshot: encoded, ContentHash: bundles[0].Hash, PublishedBy: parseUUID(requestUserID(r))})
	if err != nil {
		writeError(w, 500, "failed to publish skill version")
		return
	}
	if _, err = q.SetPublishedSkillVersion(r.Context(), db.SetPublishedSkillVersionParams{ID: skill.ID, WorkspaceID: skill.WorkspaceID, PublishedVersionID: version.ID}); err != nil {
		writeError(w, 500, "failed to update published version")
		return
	}
	if err = tx.Commit(r.Context()); err != nil {
		writeError(w, 500, "failed to commit skill version")
		return
	}
	response, err := skillVersionToResponse(version)
	if err != nil {
		writeError(w, 500, "invalid skill version snapshot")
		return
	}
	writeJSON(w, http.StatusCreated, response)
}

func (h *Handler) SetPublishedSkillVersion(w http.ResponseWriter, r *http.Request) {
	skill, ok := h.loadSkillForUser(w, r, chi.URLParam(r, "id"))
	if !ok {
		return
	}
	if !h.canManageSkill(w, r, skill) {
		return
	}
	var req struct {
		VersionID string `json:"version_id"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, 400, "invalid request body")
		return
	}
	id, ok := parseUUIDOrBadRequest(w, req.VersionID, "version_id")
	if !ok {
		return
	}
	tx, err := h.TxStarter.Begin(r.Context())
	if err != nil {
		writeError(w, 500, "failed to start transaction")
		return
	}
	defer tx.Rollback(r.Context())
	q := h.Queries.WithTx(tx)
	if _, err = q.LockSkillForVersion(r.Context(), db.LockSkillForVersionParams{ID: skill.ID, WorkspaceID: skill.WorkspaceID}); err != nil {
		writeError(w, 404, "skill not found")
		return
	}
	if _, err = q.GetSkillVersion(r.Context(), db.GetSkillVersionParams{ID: id, SkillID: skill.ID, WorkspaceID: skill.WorkspaceID}); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, 404, "skill version not found")
		} else {
			writeError(w, 500, "failed to load skill version")
		}
		return
	}
	if _, err = q.SetPublishedSkillVersion(r.Context(), db.SetPublishedSkillVersionParams{ID: skill.ID, WorkspaceID: skill.WorkspaceID, PublishedVersionID: id}); err != nil {
		writeError(w, 500, "failed to update published version")
		return
	}
	if err = tx.Commit(r.Context()); err != nil {
		writeError(w, 500, "failed to commit published version")
		return
	}
	writeJSON(w, 200, map[string]any{"published_version_id": req.VersionID})
}

func (h *Handler) SetAgentSkillVersion(w http.ResponseWriter, r *http.Request) {
	agent, ok := h.loadAgentForUser(w, r, chi.URLParam(r, "id"))
	if !ok {
		return
	}
	if !h.canManageAgent(w, r, agent) {
		return
	}
	skill, ok := h.loadSkillForUser(w, r, chi.URLParam(r, "skillId"))
	if !ok {
		return
	}
	if skill.WorkspaceID != agent.WorkspaceID {
		writeError(w, 404, "skill not found")
		return
	}
	var req map[string]json.RawMessage
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, 400, "invalid request body")
		return
	}
	raw, exists := req["version_id"]
	if !exists {
		writeError(w, 400, "version_id is required")
		return
	}
	var versionID *string
	if err := json.Unmarshal(raw, &versionID); err != nil {
		writeError(w, 400, "invalid version_id")
		return
	}
	var id pgtype.UUID
	if versionID != nil {
		id, ok = parseUUIDOrBadRequest(w, *versionID, "version_id")
		if !ok {
			return
		}
	}
	tx, err := h.TxStarter.Begin(r.Context())
	if err != nil {
		writeError(w, 500, "failed to start transaction")
		return
	}
	defer tx.Rollback(r.Context())
	q := h.Queries.WithTx(tx)
	if _, err = q.LockSkillForVersion(r.Context(), db.LockSkillForVersionParams{ID: skill.ID, WorkspaceID: agent.WorkspaceID}); err != nil {
		writeError(w, 404, "skill not found")
		return
	}
	if id.Valid {
		if _, err = q.GetSkillVersion(r.Context(), db.GetSkillVersionParams{ID: id, SkillID: skill.ID, WorkspaceID: agent.WorkspaceID}); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				writeError(w, 404, "skill version not found")
			} else {
				writeError(w, 500, "failed to load skill version")
			}
			return
		}
	}
	count, err := q.SetAgentSkillVersion(r.Context(), db.SetAgentSkillVersionParams{AgentID: agent.ID, SkillID: skill.ID, VersionID: id})
	if err != nil {
		writeError(w, 500, "failed to pin skill version")
		return
	}
	if count == 0 {
		writeError(w, 404, "agent skill not found")
		return
	}
	if err = tx.Commit(r.Context()); err != nil {
		writeError(w, 500, "failed to commit skill version pin")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
