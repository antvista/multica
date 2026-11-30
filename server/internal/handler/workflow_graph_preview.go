package handler

import (
	"encoding/json"
	"github.com/multica-ai/multica/server/internal/workflowgraph"
	"net/http"
)

// PreviewWorkflowGraph validates and simulates a submitted draft. It does not
// persist a definition/run, update an issue or call any task/executor service.
func (h *Handler) PreviewWorkflowGraph(w http.ResponseWriter, r *http.Request) {
	if _, ok := h.requireWorkspaceMember(w, r, h.resolveWorkspaceID(r), "workspace not found"); !ok {
		return
	}
	var req struct {
		Graph       workflowgraph.Graph                 `json:"graph"`
		Input       json.RawMessage                     `json:"input"`
		MockResults map[string]workflowgraph.MockResult `json:"mock_results"`
	}
	if !decodeGraphRequest(w, r, &req) {
		return
	}
	run, err := workflowgraph.Preview(req.Graph, req.Input, req.MockResults)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"preview": true, "state": run})
}
