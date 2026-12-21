package handler

import (
	"encoding/json"
	"io"
	"net/http"

	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type squadConstructionCandidate struct {
	ID           string `json:"id"`
	Name         string `json:"name"`
	RuntimeBound bool   `json:"runtime_bound"`
}
type squadConstructionHuman struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}
type squadConstructionRuntime struct {
	ID       string   `json:"id"`
	Name     string   `json:"name"`
	ModelIDs []string `json:"model_ids"`
}

type squadConstructionOptions struct {
	WorkspaceID string                       `json:"workspace_id"`
	Scopes      []squadConstructionScope     `json:"scopes"`
	Agents      []squadConstructionCandidate `json:"agents"`
	Members     []squadConstructionHuman     `json:"members"`
	AI          constructionAIAvailability   `json:"ai"`
	Runtimes    []squadConstructionRuntime   `json:"runtimes"`
}

func (h *Handler) loadSquadConstructionOptions(w http.ResponseWriter, r *http.Request) (squadConstructionOptions, string, bool) {
	result := squadConstructionOptions{Scopes: []squadConstructionScope{}, Agents: []squadConstructionCandidate{}, Members: []squadConstructionHuman{}, Runtimes: []squadConstructionRuntime{}, AI: constructionAIOptions(h.LLM)}
	workspaceID := h.resolveWorkspaceID(r)
	result.WorkspaceID = workspaceID
	member, ok := h.workspaceMember(w, r, workspaceID)
	if !ok {
		return result, workspaceID, false
	}
	userID := uuidToString(member.UserID)
	if canSuggestSquadConstruction(member.Role, userID, "workspace", "") {
		result.Scopes = append(result.Scopes, squadConstructionScope{Kind: "workspace", ID: workspaceID, Name: "Workspace"})
	}
	projects, err := h.Queries.ListProjects(r.Context(), db.ListProjectsParams{WorkspaceID: member.WorkspaceID})
	if err != nil {
		writeError(w, 500, "failed to load construction scope")
		return result, workspaceID, false
	}
	for _, project := range projects {
		owner := ""
		if project.LeadType.Valid && project.LeadType.String == "member" {
			owner = uuidToString(project.LeadID)
		}
		if canSuggestSquadConstruction(member.Role, userID, "project", owner) {
			result.Scopes = append(result.Scopes, squadConstructionScope{Kind: "project", ID: uuidToString(project.ID), Name: project.Title})
		}
	}
	squads, err := h.Queries.ListSquads(r.Context(), member.WorkspaceID)
	if err != nil {
		writeError(w, 500, "failed to load construction scope")
		return result, workspaceID, false
	}
	for _, squad := range squads {
		if canSuggestSquadConstruction(member.Role, userID, "squad", uuidToString(squad.CreatorID)) {
			result.Scopes = append(result.Scopes, squadConstructionScope{Kind: "squad", ID: uuidToString(squad.ID), Name: squad.Name})
		}
	}
	if len(result.Scopes) == 0 {
		return result, workspaceID, true
	}
	agents, err := h.Queries.ListAgents(r.Context(), member.WorkspaceID)
	if err != nil {
		writeError(w, 500, "failed to load construction candidates")
		return result, workspaceID, false
	}
	for _, agent := range agents {
		if !agent.ArchivedAt.Valid && invokeAgentDecisionWithQueries(r.Context(), h.Queries, agent, "member", userID, userID, workspaceID) {
			result.Agents = append(result.Agents, squadConstructionCandidate{ID: uuidToString(agent.ID), Name: agent.Name, RuntimeBound: agent.RuntimeID.Valid})
		}
	}
	runtimeRows, err := h.Queries.ListAgentRuntimes(r.Context(), member.WorkspaceID)
	if err != nil {
		writeError(w, 500, "failed to load construction runtimes")
		return result, workspaceID, false
	}
	for _, rt := range runtimeRows {
		if canUseRuntimeForAgent(member, rt) && rt.Provider != "qoder_cloud" {
			result.Runtimes = append(result.Runtimes, squadConstructionRuntime{ID: uuidToString(rt.ID), Name: rt.Name, ModelIDs: []string{}})
		}
	}
	members, err := h.Queries.ListMembersWithUser(r.Context(), member.WorkspaceID)
	if err != nil {
		writeError(w, 500, "failed to load construction members")
		return result, workspaceID, false
	}
	for _, candidate := range members {
		result.Members = append(result.Members, squadConstructionHuman{ID: uuidToString(candidate.UserID), Name: candidate.UserName})
	}
	return result, workspaceID, true
}

func (h *Handler) GetSquadConstructionOptions(w http.ResponseWriter, r *http.Request) {
	options, _, ok := h.loadSquadConstructionOptions(w, r)
	if ok {
		writeJSON(w, 200, options)
	}
}

func (h *Handler) SuggestSquadConstruction(w http.ResponseWriter, r *http.Request) {
	var request constructionAISuggestionRequest
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 128*1024))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&request) != nil {
		writeError(w, 400, "invalid construction suggestion request")
		return
	}
	var trailing any
	if decoder.Decode(&trailing) != io.EOF {
		writeError(w, 400, "expected one construction suggestion request")
		return
	}
	if request.Method == "" {
		request.Method = "template"
	}
	if request.Method != "template" && request.Method != "model" {
		writeError(w, 400, "unknown construction suggestion method")
		return
	}
	if request.Method == "model" {
		availability := constructionAIOptions(h.LLM)
		if !availability.Available {
			writeError(w, 503, "model suggestions unavailable: platform LLM must be configured with zero transport retries")
			return
		}
		if !request.Acknowledged || request.Model != availability.Model {
			writeError(w, 400, "model suggestions require explicit fee acknowledgement and the platform default model")
			return
		}
	}
	options, workspaceID, ok := h.loadSquadConstructionOptions(w, r)
	if !ok {
		return
	}
	authorized := false
	for _, scope := range options.Scopes {
		if scope.Kind == request.Scope.Kind && scope.ID == request.Scope.ID {
			authorized = true
			break
		}
	}
	if !authorized {
		writeError(w, 403, "construction suggestions require an authorised administrator or owner scope")
		return
	}
	if request.Method == "model" {
		h.suggestSquadConstructionAI(w, r, workspaceID, request, options)
		return
	}
	suggestion, err := buildSquadConstructionSuggestion(workspaceID, request.squadConstructionSuggestionRequest)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"scope": request.Scope, "suggestion": suggestion})
}
