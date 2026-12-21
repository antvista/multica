package handler

import (
	"context"
	"errors"
	"net/http"
)

func (h *Handler) suggestSquadConstructionAI(w http.ResponseWriter, r *http.Request, workspaceID string, request constructionAISuggestionRequest, options squadConstructionOptions) {
	input := constructionAIInput{
		Name: request.Name, Objective: request.Objective, Constraints: request.Constraints,
		Deliverables: request.Deliverables, Locale: request.Locale,
		Agents: []constructionAICandidate{}, Members: []constructionAIMember{},
	}
	// Only the already-authorized options whitelist reaches the text generator.
	// Existing agent instructions, credentials and runtime configuration stay local.
	for _, candidate := range options.Agents {
		input.Agents = append(input.Agents, constructionAICandidate{ID: candidate.ID, Name: candidate.Name, RuntimeBound: candidate.RuntimeBound})
	}
	for _, candidate := range options.Members {
		input.Members = append(input.Members, constructionAIMember{ID: candidate.ID, Name: candidate.Name})
	}
	suggestion, err := generateConstructionAISuggestion(r.Context(), h.LLM, workspaceID, request, input)
	if err != nil {
		switch {
		case errors.Is(err, errConstructionAIInput):
			writeError(w, 400, err.Error())
		case errors.Is(err, context.Canceled), errors.Is(err, context.DeadlineExceeded):
			writeError(w, 504, "model suggestion request cancelled or timed out")
		default:
			writeError(w, 502, "model suggestion failed; no resources were created")
		}
		return
	}
	if r.Context().Err() != nil {
		writeError(w, 504, "model suggestion request cancelled or timed out")
		return
	}
	writeJSON(w, 200, map[string]any{"scope": request.Scope, "suggestion": constructionAIWire(suggestion)})
}
