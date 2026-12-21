package handler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strings"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/pkg/agent"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

type constructionError struct {
	status  int
	message string
}

func (e *constructionError) Error() string                { return e.message }
func constructionReject(status int, message string) error { return &constructionError{status, message} }
func writeConstructionError(w http.ResponseWriter, err error) {
	var detail *constructionError
	if errors.As(err, &detail) {
		writeError(w, detail.status, detail.message)
		return
	}
	if isUniqueViolation(err) {
		writeError(w, 409, "construction resource already exists")
		return
	}
	writeError(w, 500, "failed to confirm squad construction")
}

func lockConstructionScope(ctx context.Context, q *db.Queries, member db.Member, scope constructionScope) error {
	owner := ""
	switch scope.Kind {
	case "workspace":
		if scope.ID != uuidToString(member.WorkspaceID) {
			return constructionReject(403, "construction scope is not authorised")
		}
	case "project":
		project, err := q.LockProjectForWorkflowChange(ctx, db.LockProjectForWorkflowChangeParams{ID: parseUUID(scope.ID), WorkspaceID: member.WorkspaceID})
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return constructionReject(404, "construction scope not found")
			}
			return err
		}
		if project.LeadType.Valid && project.LeadType.String == "member" {
			owner = uuidToString(project.LeadID)
		}
	case "squad":
		squad, err := q.LockSquadConstructionScope(ctx, db.LockSquadConstructionScopeParams{ID: parseUUID(scope.ID), WorkspaceID: member.WorkspaceID})
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return constructionReject(404, "construction scope not found")
			}
			return err
		}
		if squad.ArchivedAt.Valid {
			return constructionReject(404, "construction scope not found")
		}
		owner = uuidToString(squad.CreatorID)
	default:
		return constructionReject(400, "invalid construction scope")
	}
	if !canSuggestSquadConstruction(member.Role, uuidToString(member.UserID), scope.Kind, owner) {
		return constructionReject(403, "construction scope is not authorised")
	}
	return nil
}

func (h *Handler) constructionActor(w http.ResponseWriter, r *http.Request) (string, string, bool) {
	if isMachineCredentialActor(r) {
		writeError(w, 403, "only a human member may confirm construction")
		return "", "", false
	}
	actor, ok := requireUserID(w, r)
	if !ok {
		return "", "", false
	}
	workspace := h.resolveWorkspaceID(r)
	if _, ok := parseUUIDOrBadRequest(w, workspace, "workspace_id"); !ok {
		return "", "", false
	}
	if _, ok := parseUUIDOrBadRequest(w, actor, "actor_id"); !ok {
		return "", "", false
	}
	actor = uuidToString(parseUUID(actor))
	workspace = uuidToString(parseUUID(workspace))
	kind, _ := h.resolveActor(r, actor, workspace)
	if kind != "member" {
		writeError(w, 403, "only a human member may confirm construction")
		return "", "", false
	}
	if _, ok := h.workspaceMember(w, r, workspace); !ok {
		return "", "", false
	}
	return actor, workspace, true
}

// ConfirmSquadConstruction owns the entire batch, including its durable receipt.
// It must not call CreateAgent/CreateSquad, which commit and publish independently.
func (h *Handler) ConfirmSquadConstruction(w http.ResponseWriter, r *http.Request) {
	var input constructionConfirmationRequest
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024*1024))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&input) != nil {
		writeError(w, 400, "invalid construction confirmation request")
		return
	}
	var trailing any
	if decoder.Decode(&trailing) != io.EOF {
		writeError(w, 400, "expected one construction confirmation request")
		return
	}
	actor, workspace, ok := h.constructionActor(w, r)
	if !ok {
		return
	}
	req, digest, err := normalizeConstructionConfirmation(input, workspace)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	tx, err := h.TxStarter.Begin(r.Context())
	if err != nil {
		writeConstructionError(w, err)
		return
	}
	defer tx.Rollback(r.Context())
	q := h.Queries.WithTx(tx)
	ctx := r.Context()
	ws := parseUUID(workspace)
	uid := parseUUID(actor)
	if _, err = q.LockWorkspaceForChatSessionCreate(ctx, ws); err != nil {
		writeError(w, 404, "workspace not found")
		return
	}
	member, err := q.LockWorkflowGraphMember(ctx, db.LockWorkflowGraphMemberParams{UserID: uid, WorkspaceID: ws})
	if err != nil {
		writeError(w, 404, "workspace not found")
		return
	}
	if err = q.LockSquadConstructionRequest(ctx, workspace+"/"+actor+"/"+req.ClientRequestID); err != nil {
		writeConstructionError(w, err)
		return
	}
	receipt, err := q.GetSquadConstructionReceipt(ctx, db.GetSquadConstructionReceiptParams{WorkspaceID: ws, ActorID: uid, ClientRequestID: req.ClientRequestID})
	if err == nil {
		if receipt.PayloadDigest != digest {
			writeError(w, 409, "client_request_id was already used with a different construction plan")
			return
		}
		if err = lockConstructionScope(ctx, q, member, constructionScope{Kind: receipt.ScopeKind, ID: uuidToString(receipt.ScopeID)}); err != nil {
			writeConstructionError(w, err)
			return
		}
		result, err := constructionReceiptResult(ctx, q, receipt)
		if err != nil {
			writeConstructionError(w, err)
			return
		}
		writeJSON(w, 200, result)
		return
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		writeConstructionError(w, err)
		return
	}
	if err = lockConstructionScope(ctx, q, member, req.Scope); err != nil {
		writeConstructionError(w, err)
		return
	}
	result, created, squad, err := h.saveConstructionBatch(ctx, q, member, req, digest)
	if err != nil {
		writeConstructionError(w, err)
		return
	}
	// Build the event projection before commit: projection failures also roll back.
	summary := &squadMemberSummary{}
	members, err := q.ListSquadMembers(ctx, squad.ID)
	if err != nil {
		writeConstructionError(w, err)
		return
	}
	for _, m := range members {
		addSquadMemberPreview(summary, m.MemberType, m.MemberID, m.Role)
	}
	response := h.squadToResponse(squad)
	applySquadMemberSummary(&response, summary)
	if err = tx.Commit(ctx); err != nil {
		writeConstructionError(w, err)
		return
	}
	for _, a := range created {
		h.publish(protocol.EventAgentCreated, workspace, "member", actor, map[string]any{"agent": broadcastAgentResponse(h.agentToResponse(a))})
	}
	h.publish(protocol.EventSquadCreated, workspace, "member", actor, map[string]any{"squad": response})
	writeJSON(w, 201, result)
}

func (h *Handler) saveConstructionBatch(ctx context.Context, q *db.Queries, member db.Member, req constructionConfirmationRequest, digest string) (ConstructionConfirmationResponse, []db.Agent, db.Squad, error) {
	empty := ConstructionConfirmationResponse{}
	var noSquad db.Squad
	ws := member.WorkspaceID
	actor := uuidToString(member.UserID)
	workspace := uuidToString(ws)
	runtimeIDs := map[string]bool{}
	existing := map[string]db.Agent{}
	for _, role := range req.Suggestion.Roles {
		a := role.Agent
		if a.Kind == "new_agent" {
			runtimeIDs[a.RuntimeID] = true
		}
		if a.Kind == "existing_agent" {
			row, err := q.GetAgentInWorkspace(ctx, db.GetAgentInWorkspaceParams{ID: parseUUID(a.AgentID), WorkspaceID: ws})
			if err != nil {
				return empty, nil, noSquad, constructionReject(400, "agent is not available in this workspace")
			}
			if !row.RuntimeID.Valid {
				return empty, nil, noSquad, constructionReject(400, "all squad agents require a runtime")
			}
			existing[a.AgentID] = row
			runtimeIDs[uuidToString(row.RuntimeID)] = true
		}
	}
	// Runtime consent is locked before Agent rows, matching runtime revocation.
	runtimeKeys := make([]string, 0, len(runtimeIDs))
	for id := range runtimeIDs {
		runtimeKeys = append(runtimeKeys, id)
	}
	sort.Strings(runtimeKeys)
	runtimes := map[string]db.AgentRuntime{}
	for _, id := range runtimeKeys {
		rt, err := q.LockSquadConstructionRuntime(ctx, db.LockSquadConstructionRuntimeParams{ID: parseUUID(id), WorkspaceID: ws})
		if err != nil {
			return empty, nil, noSquad, constructionReject(400, "runtime is not available in this workspace")
		}
		if !canUseRuntimeForAgent(member, rt) {
			return empty, nil, noSquad, constructionReject(403, "runtime access is not allowed")
		}
		runtimes[id] = rt
	}
	agentKeys := make([]string, 0, len(existing))
	for id := range existing {
		agentKeys = append(agentKeys, id)
	}
	sort.Strings(agentKeys)
	for _, id := range agentKeys {
		row, err := q.LockAgentForAutopilotAssignment(ctx, db.LockAgentForAutopilotAssignmentParams{ID: parseUUID(id), WorkspaceID: ws})
		if err != nil || row.ArchivedAt.Valid || !row.RuntimeID.Valid {
			return empty, nil, noSquad, constructionReject(400, "agent is not available in this workspace")
		}
		if row.RuntimeID != existing[id].RuntimeID {
			return empty, nil, noSquad, constructionReject(409, "agent runtime changed; retry construction")
		}
		if !invokeAgentDecisionWithQueries(ctx, q, row, "member", actor, actor, workspace) {
			return empty, nil, noSquad, constructionReject(403, "agent invocation is not allowed")
		}
		existing[id] = row
	}
	created := []db.Agent{}
	roleIDs := map[string]pgtype.UUID{}
	agentIDs := []pgtype.UUID{}
	for _, role := range req.Suggestion.Roles {
		choice := role.Agent
		switch choice.Kind {
		case "member":
			human, err := q.LockWorkflowGraphMember(ctx, db.LockWorkflowGraphMemberParams{UserID: parseUUID(choice.MemberID), WorkspaceID: ws})
			if err != nil {
				return empty, nil, noSquad, constructionReject(400, "member is not available in this workspace")
			}
			roleIDs[role.ID] = human.UserID
		case "existing_agent":
			roleIDs[role.ID] = existing[choice.AgentID].ID
			agentIDs = append(agentIDs, existing[choice.AgentID].ID)
		case "new_agent":
			rt := runtimes[choice.RuntimeID]
			if err := validateConstructionNewAgent(choice, rt); err != nil {
				return empty, nil, noSquad, err
			}
			for _, skill := range choice.SkillIDs {
				if _, err := q.LockSquadConstructionSkill(ctx, db.LockSquadConstructionSkillParams{ID: parseUUID(skill), WorkspaceID: ws}); err != nil {
					return empty, nil, noSquad, constructionReject(400, "skill is not available in this workspace")
				}
			}
			row, err := q.CreateAgent(ctx, db.CreateAgentParams{WorkspaceID: ws, Name: choice.Name, Description: choice.Description, Instructions: choice.Instructions, RuntimeMode: rt.RuntimeMode, RuntimeID: rt.ID, RuntimeConfig: []byte("{}"), CustomEnv: []byte("{}"), CustomArgs: []byte("[]"), ConversationStarters: []byte("[]"), Visibility: "private", PermissionMode: "private", MaxConcurrentTasks: 1, OwnerID: member.UserID, Model: pgtype.Text{String: choice.Model, Valid: choice.Model != ""}})
			if err != nil {
				return empty, nil, noSquad, err
			}
			for _, skill := range choice.SkillIDs {
				if err := q.AddAgentSkill(ctx, db.AddAgentSkillParams{AgentID: row.ID, SkillID: parseUUID(skill)}); err != nil {
					return empty, nil, noSquad, err
				}
			}
			created = append(created, row)
			roleIDs[role.ID] = row.ID
			agentIDs = append(agentIDs, row.ID)
		}
	}
	squad, err := q.CreateSquad(ctx, db.CreateSquadParams{WorkspaceID: ws, Name: req.Suggestion.Name, Description: req.Description, LeaderID: roleIDs[req.Suggestion.LeaderRoleID], CreatorID: member.UserID})
	if err != nil {
		return empty, nil, noSquad, err
	}
	instructions := constructionSquadInstructions(req.Suggestion, roleIDs)
	squad, err = q.UpdateSquad(ctx, db.UpdateSquadParams{ID: squad.ID, Instructions: pgtype.Text{String: instructions, Valid: true}})
	if err != nil {
		return empty, nil, noSquad, err
	}
	for _, role := range req.Suggestion.Roles {
		kind := "agent"
		if role.Agent.Kind == "member" {
			kind = "member"
		}
		membershipRole := "worker"
		if role.ID == req.Suggestion.LeaderRoleID {
			membershipRole = "leader"
		}
		if _, err := q.AddSquadMember(ctx, db.AddSquadMemberParams{SquadID: squad.ID, MemberType: kind, MemberID: roleIDs[role.ID], Role: membershipRole}); err != nil {
			return empty, nil, noSquad, err
		}
	}
	if err := q.CreateSquadConstructionReceipt(ctx, db.CreateSquadConstructionReceiptParams{WorkspaceID: ws, ActorID: member.UserID, ClientRequestID: req.ClientRequestID, PayloadDigest: digest, ScopeKind: req.Scope.Kind, ScopeID: parseUUID(req.Scope.ID), SquadID: squad.ID, AgentIds: agentIDs}); err != nil {
		return empty, nil, noSquad, err
	}
	result := ConstructionConfirmationResponse{SquadID: uuidToString(squad.ID), ClientRequestID: req.ClientRequestID, AgentIDs: []string{}}
	for _, id := range agentIDs {
		result.AgentIDs = append(result.AgentIDs, uuidToString(id))
	}
	return result, created, squad, nil
}

// This contract accepts only the ordinary CreateAgent subset present in
// TeamSuggestion: private ownership, default parameters, explicit runtime/model.
func validateConstructionNewAgent(choice constructionAgentChoice, rt db.AgentRuntime) error {
	if utf8.RuneCountInString(choice.Description) > maxAgentDescriptionLength {
		return constructionReject(400, fmt.Sprintf("agent description must be %d characters or fewer", maxAgentDescriptionLength))
	}
	if err := agent.ValidateCustomArgs(rt.Provider, nil); err != nil {
		return constructionReject(400, err.Error())
	}
	if rt.Provider == "qoder_cloud" {
		if err := validateQoderAgentConfig([]byte("{}")); err != nil {
			return constructionReject(400, err.Error())
		}
		if err := (qoderOverrides{skills: len(choice.SkillIDs), model: choice.Model}).validate(); err != nil {
			return constructionReject(400, err.Error())
		}
	}
	return nil
}

func constructionSquadInstructions(s constructionSuggestion, roleIDs map[string]pgtype.UUID) string {
	parts := []string{s.Objective}
	if len(s.Constraints) > 0 {
		parts = append(parts, "Constraints:\n"+strings.Join(s.Constraints, "\n"))
	}
	if len(s.Deliverables) > 0 {
		parts = append(parts, "Deliverables:\n"+strings.Join(s.Deliverables, "\n"))
	}
	for _, role := range s.Roles {
		parts = append(parts, role.Title+" ["+role.ID+"] assigned to "+role.Agent.Kind+":"+uuidToString(roleIDs[role.ID])+"\n"+role.Responsibility+"\nDeliverables: "+strings.Join(role.Deliverables, "; ")+"\nAcceptance: "+strings.Join(role.Acceptance, "; ")+"\nCollaborates with: "+strings.Join(role.CollaboratesWith, ", "))
	}
	return strings.Join(parts, "\n\n")
}

func constructionReceiptResult(ctx context.Context, q *db.Queries, receipt db.SquadConstructionReceipt) (ConstructionConfirmationResponse, error) {
	result := ConstructionConfirmationResponse{SquadID: uuidToString(receipt.SquadID), ClientRequestID: receipt.ClientRequestID, AgentIDs: []string{}}
	squad, err := q.GetSquadInWorkspace(ctx, db.GetSquadInWorkspaceParams{ID: receipt.SquadID, WorkspaceID: receipt.WorkspaceID})
	if err != nil || squad.ArchivedAt.Valid {
		return result, constructionReject(404, "committed construction result is no longer available")
	}
	for _, id := range receipt.AgentIds {
		row, err := q.GetAgentInWorkspace(ctx, db.GetAgentInWorkspaceParams{ID: id, WorkspaceID: receipt.WorkspaceID})
		if err != nil || row.ArchivedAt.Valid {
			return result, constructionReject(404, "committed construction result is no longer available")
		}
		result.AgentIDs = append(result.AgentIDs, uuidToString(id))
	}
	return result, nil
}

// GetSquadConstructionReceipt restores a lost confirmation response only for
// its original human actor and currently authorised scope.
func (h *Handler) GetSquadConstructionReceipt(w http.ResponseWriter, r *http.Request) {
	actor, workspace, ok := h.constructionActor(w, r)
	if !ok {
		return
	}
	clientID := strings.TrimSpace(chi.URLParam(r, "clientRequestID"))
	if clientID == "" || utf8.RuneCountInString(clientID) > 128 {
		writeError(w, 400, "invalid client_request_id")
		return
	}
	tx, err := h.TxStarter.Begin(r.Context())
	if err != nil {
		writeConstructionError(w, err)
		return
	}
	defer tx.Rollback(r.Context())
	q := h.Queries.WithTx(tx)
	ctx := r.Context()
	ws := parseUUID(workspace)
	if _, err = q.LockWorkspaceForChatSessionCreate(ctx, ws); err != nil {
		writeError(w, 404, "workspace not found")
		return
	}
	member, err := q.LockWorkflowGraphMember(ctx, db.LockWorkflowGraphMemberParams{UserID: parseUUID(actor), WorkspaceID: ws})
	if err != nil {
		writeError(w, 404, "workspace not found")
		return
	}
	receipt, err := q.GetSquadConstructionReceipt(ctx, db.GetSquadConstructionReceiptParams{WorkspaceID: ws, ActorID: member.UserID, ClientRequestID: clientID})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, 404, "construction receipt not found")
		} else {
			writeConstructionError(w, err)
		}
		return
	}
	if err = lockConstructionScope(ctx, q, member, constructionScope{Kind: receipt.ScopeKind, ID: uuidToString(receipt.ScopeID)}); err != nil {
		writeConstructionError(w, err)
		return
	}
	result, err := constructionReceiptResult(ctx, q, receipt)
	if err != nil {
		writeConstructionError(w, err)
		return
	}
	writeJSON(w, 200, result)
}
