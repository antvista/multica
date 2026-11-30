package handler

import (
	"context"
	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/workflowgraph"
	"testing"
)

func TestWorkflowGraphPreviewHasNoPersistentOrAgentEffects(t *testing.T) {
	h := graphTestHandler(t)
	body := map[string]any{"graph": graphFixture(), "input": map[string]any{"priority": "high"}, "mock_results": map[string]any{"left": map[string]any{"output": map[string]any{"ok": true}}}}
	var response struct {
		Preview bool              `json:"preview"`
		State   workflowgraph.Run `json:"state"`
	}
	testutil.Call(t, h.PreviewWorkflowGraph, newRequest("POST", "/api/issue-workflows/graph-preview", body)).Want(200).JSON(&response)
	if !response.Preview || response.State.Nodes["left"].Status != "succeeded" || response.State.Nodes["right"].Status != "ready" || response.State.Nodes["join"].Status != "pending" {
		t.Fatal("incorrect non-persistent preview")
	}
	for _, table := range []string{"issue_workflow_graph", "issue_workflow_graph_run"} {
		var count int
		if err := h.DB.QueryRow(context.Background(), "SELECT count(*) FROM "+table).Scan(&count); err != nil || count != 0 {
			t.Fatalf("preview wrote to %s: %d %v", table, count, err)
		}
	}
	outsider := dbfx.User(t, "Preview outsider", uuid.NewString()+"@example.test")
	req := newRequest("POST", "/api/issue-workflows/graph-preview", body)
	req.Header.Set("X-User-ID", outsider)
	testutil.Call(t, h.PreviewWorkflowGraph, req).Want(404)
	body["mock_results"] = map[string]any{"unknown": map[string]any{"output": map[string]any{}}}
	testutil.Call(t, h.PreviewWorkflowGraph, newRequest("POST", "/api/issue-workflows/graph-preview", body)).Want(400)
}
