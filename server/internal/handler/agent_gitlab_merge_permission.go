package handler

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type AgentGitLabMergePermissionsResponse struct {
	Permissions []AgentGitLabMergePermission `json:"permissions"`
	CanManage   bool                         `json:"can_manage"`
	Available   bool                         `json:"available"`
}

func (h *Handler) loadReadableGitLabPermissionAgent(w http.ResponseWriter, r *http.Request) (db.Agent, bool) {
	agent, ok := h.loadAgentForUser(w, r, chi.URLParam(r, "id"))
	if !ok {
		return agent, false
	}
	ws := uuidToString(agent.WorkspaceID)
	actorType, actorID := h.resolveActor(r, requestUserID(r), ws)
	if !h.canAccessPrivateAgent(r.Context(), agent, actorType, actorID, ws) {
		writeError(w, http.StatusForbidden, "you do not have access to this agent")
		return agent, false
	}
	return agent, true
}

func (h *Handler) agentGitLabPermissionsResponse(ctx context.Context, q *db.Queries, agent db.Agent, canManage bool) (AgentGitLabMergePermissionsResponse, error) {
	out := AgentGitLabMergePermissionsResponse{Permissions: []AgentGitLabMergePermission{}, CanManage: canManage, Available: h.isVCSAvailable() && h.isVCSConfigured()}
	if !out.Available {
		out.CanManage = false
		return out, nil
	}
	rows, err := q.ListAgentGitLabMergePermissions(ctx, db.ListAgentGitLabMergePermissionsParams{WorkspaceID: agent.WorkspaceID, AgentID: agent.ID})
	if err != nil {
		return out, err
	}
	for _, p := range rows {
		out.Permissions = append(out.Permissions, AgentGitLabMergePermission{ConnectionID: uuidToString(p.ConnectionID), ProjectPath: p.ProjectPath, TargetBranches: p.TargetBranches, AllowSquash: p.AllowSquash, AllowRemoveSourceBranch: p.AllowRemoveSourceBranch})
	}
	return out, nil
}

func (h *Handler) GetAgentGitLabMergePermissions(w http.ResponseWriter, r *http.Request) {
	agent, ok := h.loadReadableGitLabPermissionAgent(w, r)
	if !ok {
		return
	}
	out, err := h.agentGitLabPermissionsResponse(r.Context(), h.Queries, agent, h.gitLabHumanManager(r, agent.WorkspaceID))
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load agent merge permissions")
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *Handler) PutAgentGitLabMergePermissions(w http.ResponseWriter, r *http.Request) {
	if isMachineCredentialActor(r) {
		writeError(w, http.StatusForbidden, "only human managers can configure agent merge permissions")
		return
	}
	if !h.requireVCSReady(w) {
		return
	}
	agent, ok := h.loadReadableGitLabPermissionAgent(w, r)
	if !ok || !h.requireVCSHumanManager(w, r, uuidToString(agent.WorkspaceID)) {
		return
	}
	var req struct {
		Permissions *[]AgentGitLabMergePermission `json:"permissions"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req) != nil || req.Permissions == nil {
		writeError(w, http.StatusBadRequest, "permissions must be an array")
		return
	}
	if err := validateAgentGitLabMergePermissions(*req.Permissions); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	tx, err := h.TxStarter.Begin(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to start permission transaction")
		return
	}
	defer tx.Rollback(r.Context())
	q := h.Queries.WithTx(tx)
	if _, err := q.LockWorkspaceForChatSessionCreate(r.Context(), agent.WorkspaceID); err != nil {
		writeError(w, http.StatusNotFound, "workspace not found")
		return
	}
	member, err := q.LockWorkflowGraphMember(r.Context(), db.LockWorkflowGraphMemberParams{UserID: parseUUID(requestUserID(r)), WorkspaceID: agent.WorkspaceID})
	if err != nil || !roleAllowed(member.Role, "owner", "admin") {
		writeError(w, http.StatusForbidden, "only human managers can configure agent merge permissions")
		return
	}
	// Serialize whole-set replacements on the agent row.
	locked, err := q.GetAgentForUpdate(r.Context(), agent.ID)
	if err != nil || locked.WorkspaceID != agent.WorkspaceID {
		writeError(w, http.StatusNotFound, "agent not found")
		return
	}
	if !h.validateGitLabPermissionConnections(w, r, q, agent.WorkspaceID, *req.Permissions) {
		return
	}
	if err := replaceAgentGitLabPermissions(r.Context(), q, agent, parseUUID(requestUserID(r)), *req.Permissions); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save agent merge permissions")
		return
	}
	out, err := h.agentGitLabPermissionsResponse(r.Context(), q, agent, true)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load agent merge permissions")
		return
	}
	if err := tx.Commit(r.Context()); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to commit agent merge permissions")
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *Handler) validateGitLabPermissionConnections(w http.ResponseWriter, r *http.Request, q *db.Queries, ws pgtype.UUID, permissions []AgentGitLabMergePermission) bool {
	for _, p := range permissions {
		id, ok := parseUUIDOrBadRequest(w, p.ConnectionID, "connection_id")
		if !ok {
			return false
		}
		if _, err := q.LockGitLabPermissionConnection(r.Context(), db.LockGitLabPermissionConnectionParams{ID: id, WorkspaceID: ws}); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				writeError(w, http.StatusBadRequest, "connection_id must identify a GitLab connection in this workspace")
			} else {
				writeError(w, http.StatusInternalServerError, "failed to validate GitLab connection")
			}
			return false
		}
	}
	return true
}

func replaceAgentGitLabPermissions(ctx context.Context, q *db.Queries, agent db.Agent, authorizedBy pgtype.UUID, permissions []AgentGitLabMergePermission) error {
	if err := q.DeleteAgentGitLabMergePermissions(ctx, db.DeleteAgentGitLabMergePermissionsParams{WorkspaceID: agent.WorkspaceID, AgentID: agent.ID}); err != nil {
		return err
	}
	for _, p := range permissions {
		if err := q.InsertAgentGitLabMergePermission(ctx, db.InsertAgentGitLabMergePermissionParams{WorkspaceID: agent.WorkspaceID, AgentID: agent.ID, ConnectionID: parseUUID(p.ConnectionID), ProjectPath: p.ProjectPath, TargetBranches: p.TargetBranches, AllowSquash: p.AllowSquash, AllowRemoveSourceBranch: p.AllowRemoveSourceBranch, AuthorizedByID: authorizedBy}); err != nil {
			return err
		}
	}
	return nil
}

func (h *Handler) gitLabPersistentTaskPermission(r *http.Request, issue db.Issue, pr db.VcsPullRequest, targetBranch string, squash, removeSourceBranch bool) (bool, error) {
	if r.Header.Get("X-Actor-Source") != "task_token" {
		return false, nil
	}
	agentID, err := util.ParseUUID(r.Header.Get("X-Agent-ID"))
	if err != nil || !h.gitLabTaskMatches(r, issue, agentID) {
		return false, nil
	}
	agent, err := h.Queries.GetAgentInWorkspace(r.Context(), db.GetAgentInWorkspaceParams{ID: agentID, WorkspaceID: issue.WorkspaceID})
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if agent.ArchivedAt.Valid {
		return false, nil
	}
	permissions, err := h.Queries.ListAgentGitLabMergePermissions(r.Context(), db.ListAgentGitLabMergePermissionsParams{WorkspaceID: issue.WorkspaceID, AgentID: agentID})
	if err != nil {
		return false, err
	}
	for _, p := range permissions {
		if p.ConnectionID == pr.ConnectionID && agentGitLabPermissionMatches(p, pr.RepoOwner+"/"+pr.RepoName, targetBranch, squash, removeSourceBranch) {
			return true, nil
		}
	}
	return false, nil
}
