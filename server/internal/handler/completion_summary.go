package handler

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/tasksummary"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type completionSummaryTarget struct {
	ID             string `json:"id"`
	InstallationID string `json:"installation_id"`
	ChannelType    string `json:"channel_type"`
	ChatID         string `json:"chat_id"`
	ChatType       string `json:"chat_type"`
	Label          string `json:"label"`
}
type completionSummaryDelivery struct {
	ID              string  `json:"id"`
	IssueID         string  `json:"issue_id"`
	IssueIdentifier string  `json:"issue_identifier"`
	Status          string  `json:"status"`
	Title           string  `json:"title"`
	Attempts        int32   `json:"attempts"`
	Error           *string `json:"error"`
	DeliveredAt     *string `json:"delivered_at"`
	CreatedAt       string  `json:"created_at"`
}
type completionSummaryResponse struct {
	Enabled      bool                       `json:"enabled"`
	CanManage    bool                       `json:"can_manage"`
	Available    bool                       `json:"available"`
	TargetID     *string                    `json:"target_id"`
	Targets      []completionSummaryTarget  `json:"targets"`
	LastDelivery *completionSummaryDelivery `json:"last_delivery"`
}

func (h *Handler) loadCompletionSummaryAgent(w http.ResponseWriter, r *http.Request) (db.Agent, bool) {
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
func (h *Handler) loadCompletionSummaryInstallation(w http.ResponseWriter, r *http.Request, agent db.Agent) (pgtype.UUID, bool) {
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "installationId"), "installationId")
	if !ok {
		return id, false
	}
	_, err := h.Queries.GetCompletionSummaryInstallation(r.Context(), db.GetCompletionSummaryInstallationParams{WorkspaceID: agent.WorkspaceID, AgentID: agent.ID, ID: id})
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, "channel binding not found")
		return id, false
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load channel binding")
		return id, false
	}
	return id, true
}

func (h *Handler) completionSummaryManager(r *http.Request, agent db.Agent) bool {
	if isMachineCredentialActor(r) {
		return false
	}
	member, err := h.getWorkspaceMember(r.Context(), requestUserID(r), uuidToString(agent.WorkspaceID))
	if err != nil {
		return false
	}
	return completionSummaryManagerAllowed(false, uuidToString(agent.OwnerID), requestUserID(r), member.Role)
}
func completionSummaryManagerAllowed(machine bool, owner, user, role string) bool {
	return !machine && user != "" && (owner == user || roleAllowed(role, "owner", "admin"))
}
func (h *Handler) completionSummaryResponse(ctx context.Context, q *db.Queries, agent db.Agent, installationID pgtype.UUID, canManage bool) (completionSummaryResponse, error) {
	out := completionSummaryResponse{CanManage: canManage, Targets: []completionSummaryTarget{}}
	settings, err := q.GetAgentCompletionSummary(ctx, db.GetAgentCompletionSummaryParams{WorkspaceID: agent.WorkspaceID, AgentID: agent.ID, InstallationID: installationID})
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return out, err
	}
	if err == nil {
		out.Enabled = settings.Enabled
		out.TargetID = uuidToPtr(settings.TargetID)
	}
	targets, err := q.ListCompletionSummaryTargets(ctx, db.ListCompletionSummaryTargetsParams{WorkspaceID: agent.WorkspaceID, AgentID: agent.ID, InstallationID: installationID})
	if err != nil {
		return out, err
	}
	for _, t := range targets {
		if h.CompletionSummary == nil || !h.CompletionSummary.Supports(t.ChannelType) {
			continue
		}
		label := t.Title
		if label == "" {
			label = t.ChannelType + " · " + t.ChannelChatID
		}
		out.Targets = append(out.Targets, completionSummaryTarget{ID: uuidToString(t.ChatSessionID), InstallationID: uuidToString(t.InstallationID), ChannelType: t.ChannelType, ChatID: t.ChannelChatID, ChatType: t.ChatType, Label: tasksummary.SafeText(label, 160)})
	}
	out.Available = len(out.Targets) > 0
	d, err := q.GetLatestCompletionSummaryDelivery(ctx, db.GetLatestCompletionSummaryDeliveryParams{WorkspaceID: agent.WorkspaceID, AgentID: agent.ID, InstallationID: installationID})
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return out, err
	}
	if err == nil {
		var delivered *string
		if d.DeliveredAt.Valid {
			s := d.DeliveredAt.Time.UTC().Format("2006-01-02T15:04:05.999999999Z07:00")
			delivered = &s
		}
		var lastError *string
		if d.LastError.Valid {
			s := d.LastError.String
			lastError = &s
		}
		out.LastDelivery = &completionSummaryDelivery{ID: uuidToString(d.ID), IssueID: uuidToString(d.IssueID), IssueIdentifier: d.IssueIdentifier, Status: d.Status, Title: d.Title, Attempts: d.Attempts, Error: lastError, DeliveredAt: delivered, CreatedAt: d.CreatedAt.Time.UTC().Format("2006-01-02T15:04:05.999999999Z07:00")}
	}
	return out, nil
}
func (h *Handler) GetAgentCompletionSummary(w http.ResponseWriter, r *http.Request) {
	agent, ok := h.loadCompletionSummaryAgent(w, r)
	if !ok {
		return
	}
	installationID, ok := h.loadCompletionSummaryInstallation(w, r, agent)
	if !ok {
		return
	}
	out, err := h.completionSummaryResponse(r.Context(), h.Queries, agent, installationID, h.completionSummaryManager(r, agent))
	if err != nil {
		writeError(w, 500, "failed to load completion summary")
		return
	}
	writeJSON(w, 200, out)
}

type completionSummaryRequest struct {
	Enabled  *bool   `json:"enabled"`
	TargetID *string `json:"target_id"`
}

func decodeCompletionSummaryRequest(reader io.Reader) (completionSummaryRequest, error) {
	var req completionSummaryRequest
	decoder := json.NewDecoder(reader)
	decoder.DisallowUnknownFields()
	err := decoder.Decode(&req)
	if err != nil {
		return req, err
	}
	if req.Enabled == nil {
		return req, errors.New("enabled must be a boolean")
	}
	var trailing any
	if decoder.Decode(&trailing) != io.EOF {
		return req, errors.New("invalid request body")
	}
	return req, nil
}
func (h *Handler) PutAgentCompletionSummary(w http.ResponseWriter, r *http.Request) {
	if isMachineCredentialActor(r) {
		writeError(w, 403, "only human owners or managers can configure summaries")
		return
	}
	agent, ok := h.loadCompletionSummaryAgent(w, r)
	if !ok {
		return
	}
	installationID, ok := h.loadCompletionSummaryInstallation(w, r, agent)
	if !ok {
		return
	}
	if !h.completionSummaryManager(r, agent) {
		writeError(w, 403, "only human owners or managers can configure summaries")
		return
	}
	req, err := decodeCompletionSummaryRequest(http.MaxBytesReader(w, r.Body, 8192))
	if err != nil {
		writeError(w, 400, "enabled must be a boolean and target_id a session ID or null")
		return
	}
	var target pgtype.UUID
	if req.TargetID != nil {
		var ok bool
		target, ok = parseUUIDOrBadRequest(w, *req.TargetID, "target_id")
		if !ok {
			return
		}
	}
	tx, err := h.TxStarter.Begin(r.Context())
	if err != nil {
		writeError(w, 500, "failed to start summary transaction")
		return
	}
	defer tx.Rollback(r.Context())
	q := h.Queries.WithTx(tx)
	locked, err := q.GetAgentForUpdate(r.Context(), agent.ID)
	if err != nil || locked.WorkspaceID != agent.WorkspaceID {
		writeError(w, 404, "agent not found")
		return
	}
	member, err := q.LockWorkflowGraphMember(r.Context(), db.LockWorkflowGraphMemberParams{UserID: parseUUID(requestUserID(r)), WorkspaceID: agent.WorkspaceID})
	if err != nil || !completionSummaryManagerAllowed(false, uuidToString(locked.OwnerID), requestUserID(r), member.Role) {
		writeError(w, 403, "only human owners or managers can configure summaries")
		return
	}
	if *req.Enabled || target.Valid {
		targets, err := q.ListCompletionSummaryTargets(r.Context(), db.ListCompletionSummaryTargetsParams{WorkspaceID: agent.WorkspaceID, AgentID: agent.ID, InstallationID: installationID})
		if err != nil {
			writeError(w, 500, "failed to validate summary target")
			return
		}
		found := false
		for _, t := range targets {
			if t.ChatSessionID == target && h.CompletionSummary != nil && h.CompletionSummary.Supports(t.ChannelType) {
				found = true
				break
			}
		}
		if !found {
			writeError(w, 400, "target_id must identify an active supported channel session for this agent")
			return
		}
	}
	previous, err := q.GetAgentCompletionSummary(r.Context(), db.GetAgentCompletionSummaryParams{WorkspaceID: agent.WorkspaceID, AgentID: agent.ID, InstallationID: installationID})
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		writeError(w, 500, "failed to load summary configuration")
		return
	}
	if !*req.Enabled || previous.TargetID != target {
		if err := q.CancelPendingCompletionSummaries(r.Context(), db.CancelPendingCompletionSummariesParams{WorkspaceID: agent.WorkspaceID, AgentID: agent.ID, InstallationID: installationID}); err != nil {
			writeError(w, 500, "failed to cancel pending summaries")
			return
		}
	}
	if _, err := q.PutAgentCompletionSummary(r.Context(), db.PutAgentCompletionSummaryParams{WorkspaceID: agent.WorkspaceID, AgentID: agent.ID, InstallationID: installationID, Enabled: *req.Enabled, TargetID: target}); err != nil {
		writeError(w, 500, "failed to save summary configuration")
		return
	}
	out, err := h.completionSummaryResponse(r.Context(), q, agent, installationID, true)
	if err != nil {
		writeError(w, 500, "failed to load summary configuration")
		return
	}
	if tx.Commit(r.Context()) != nil {
		writeError(w, 500, "failed to commit summary configuration")
		return
	}
	writeJSON(w, 200, out)
}
func (h *Handler) RetryAgentCompletionSummary(w http.ResponseWriter, r *http.Request) {
	if isMachineCredentialActor(r) {
		writeError(w, 403, "only human owners or managers can retry summaries")
		return
	}
	agent, ok := h.loadCompletionSummaryAgent(w, r)
	if !ok {
		return
	}
	installationID, ok := h.loadCompletionSummaryInstallation(w, r, agent)
	if !ok {
		return
	}
	if !h.completionSummaryManager(r, agent) {
		writeError(w, 403, "only human owners or managers can retry summaries")
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "deliveryId"), "deliveryId")
	if !ok {
		return
	}
	n, err := h.Queries.RetryCompletionSummaryDelivery(r.Context(), db.RetryCompletionSummaryDeliveryParams{ID: id, WorkspaceID: agent.WorkspaceID, AgentID: agent.ID, InstallationID: installationID})
	if err != nil {
		writeError(w, 500, "failed to retry summary")
		return
	}
	if n != 1 {
		writeError(w, 409, "only failed deliveries for this agent can be retried")
		return
	}
	out, err := h.completionSummaryResponse(r.Context(), h.Queries, agent, installationID, true)
	if err != nil {
		writeError(w, 500, "failed to load summary configuration")
		return
	}
	writeJSON(w, 200, out)
}
