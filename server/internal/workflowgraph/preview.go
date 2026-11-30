package workflowgraph

import (
	"encoding/json"
	"errors"
	"fmt"
)

// MockResult is an explicit simulation fixture, never an instruction to run a tool.
type MockResult struct {
	Output json.RawMessage `json:"output,omitempty"`
	Error  string          `json:"error,omitempty"`
}

// Preview advances a fresh in-memory snapshot only when an activated task has a
// supplied result. Missing results leave tasks ready and dependent conditions waiting.
func Preview(graph Graph, input json.RawMessage, mocks map[string]MockResult) (*Run, error) {
	run, err := Start(graph, input)
	if err != nil {
		return nil, err
	}
	tasks := map[string]bool{}
	for _, node := range graph.Nodes {
		if node.Type == "task" {
			tasks[node.ID] = true
		}
	}
	for id, mock := range mocks {
		if !tasks[id] {
			return nil, fmt.Errorf("mock result %q must reference a task", id)
		}
		if mock.Error != "" {
			if len(mock.Error) > 2000 || len(mock.Output) > 0 {
				return nil, errors.New("failed mock needs only a reason up to 2000 bytes")
			}
		} else {
			if len(mock.Output) == 0 {
				return nil, errors.New("successful mock needs an explicit JSON output object")
			}
			if err := jsonObject(mock.Output); err != nil {
				return nil, err
			}
		}
	}
	for progress := true; progress; {
		progress = false
		for _, node := range graph.Nodes {
			state := run.Nodes[node.ID]
			mock, exists := mocks[node.ID]
			if state.Status != "ready" || !exists {
				continue
			}
			if err := run.Apply(Action{Type: "start", NodeID: node.ID, Attempt: state.Attempt}); err != nil {
				return nil, err
			}
			action := Action{Type: "succeed", NodeID: node.ID, Attempt: state.Attempt, Output: mock.Output}
			if mock.Error != "" {
				action.Type = "fail"
				action.Error = mock.Error
			}
			if err := run.Apply(action); err != nil {
				return nil, err
			}
			progress = true
		}
	}
	return run, nil
}
