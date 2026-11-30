package workflowgraph

import (
	"encoding/json"
	"testing"
)

func sampleGraph() Graph {
	return Graph{Version: 1, Entry: "start", Nodes: []Node{
		{ID: "start", Type: "start", Next: []string{"choice"}},
		{ID: "choice", Type: "condition", Cases: []Branch{{When: Predicate{Path: "input.priority", Op: "eq", Value: json.RawMessage(`"high"`)}, Target: "fork"}}, Default: "simple"},
		{ID: "fork", Type: "fork", Next: []string{"code", "review"}},
		{ID: "code", Type: "task", Label: "Build", Next: []string{"join"}},
		{ID: "review", Type: "task", Label: "Review", Next: []string{"join"}},
		{ID: "join", Type: "join", Next: []string{"end"}},
		{ID: "simple", Type: "task", Next: []string{"end"}},
		{ID: "end", Type: "end"},
	}}
}
func event(t *testing.T, run *Run, node, action string, output json.RawMessage) {
	t.Helper()
	attempt := run.Nodes[node].Attempt
	if err := run.Apply(Action{NodeID: node, Type: action, Attempt: attempt, Output: output}); err != nil {
		t.Fatalf("%s %s: %v", node, action, err)
	}
}
func TestConditionForkAllJoinAndFailedBranchRetry(t *testing.T) {
	graph := sampleGraph()
	run, err := Start(graph, json.RawMessage(`{"priority":"high"}`))
	if err != nil {
		t.Fatal(err)
	}
	if run.Nodes["code"].Status != "ready" || run.Nodes["review"].Status != "ready" || run.Nodes["simple"].Status != "skipped" {
		t.Fatalf("nodes=%+v", run.Nodes)
	}
	event(t, run, "code", "start", nil)
	event(t, run, "review", "start", nil)
	if run.Nodes["code"].Status != "running" || run.Nodes["review"].Status != "running" {
		t.Fatal("parallel branches not simultaneously running")
	}
	event(t, run, "code", "succeed", json.RawMessage(`{"artifact":"built"}`))
	if run.Nodes["join"].Status != "pending" {
		t.Fatal("join released before all branches")
	}
	event(t, run, "review", "fail", nil)
	if run.Status != "blocked" {
		t.Fatalf("status=%s", run.Status)
	}
	oldAttempt := run.Nodes["review"].Attempt
	event(t, run, "review", "retry", nil)
	if run.Nodes["code"].Status != "succeeded" || run.Nodes["code"].Attempt != 1 || run.Nodes["review"].Attempt != oldAttempt+1 {
		t.Fatal("retry restarted successful branch")
	}
	if len(run.Nodes["review"].History) != 1 || run.Nodes["review"].History[0].Status != "failed" {
		t.Fatal("retry lost failed attempt history")
	}
	if err := run.Apply(Action{NodeID: "review", Type: "succeed", Attempt: oldAttempt}); err == nil {
		t.Fatal("accepted late old attempt")
	}
	event(t, run, "review", "start", nil)
	event(t, run, "review", "succeed", json.RawMessage(`{"approved":true}`))
	if run.Status != "succeeded" || run.Nodes["join"].Status != "succeeded" || run.Nodes["end"].Status != "succeeded" {
		t.Fatalf("status=%s nodes=%+v", run.Status, run.Nodes)
	}
	if err := run.Apply(Action{NodeID: "code", Type: "start", Attempt: 1}); err == nil {
		t.Fatal("accepted terminal run action")
	}
}
func TestDefaultBranchAndPersistenceSnapshot(t *testing.T) {
	graph := sampleGraph()
	run, err := Start(graph, json.RawMessage(`{"priority":"low"}`))
	if err != nil {
		t.Fatal(err)
	}
	if run.Nodes["simple"].Status != "ready" || run.Nodes["code"].Status != "skipped" {
		t.Fatal("incorrect default route")
	}
	graph.Nodes[0].Next[0] = "missing"
	raw, err := json.Marshal(run)
	if err != nil {
		t.Fatal(err)
	}
	var restored Run
	if err := json.Unmarshal(raw, &restored); err != nil {
		t.Fatal(err)
	}
	event(t, &restored, "simple", "start", nil)
	event(t, &restored, "simple", "succeed", nil)
	if restored.Status != "succeeded" {
		t.Fatal("snapshot depended on edited definition")
	}
}
func TestValidateRejectsCycleBadTargetsAndAmbiguousFanIn(t *testing.T) {
	for _, kind := range []string{"cycle", "missing", "duplicate", "fan-in", "operator"} {
		t.Run(kind, func(t *testing.T) {
			g := sampleGraph()
			switch kind {
			case "cycle":
				g.Nodes[7].Type = "task"
				g.Nodes[7].Next = []string{"start"}
			case "missing":
				g.Nodes[0].Next = []string{"not-found"}
			case "duplicate":
				g.Nodes[1].ID = "start"
			case "fan-in":
				g.Nodes[5].Type = "task"
			case "operator":
				g.Nodes[1].Cases[0].When.Op = "javascript"
			}
			if err := g.Validate(); err == nil {
				t.Fatal("accepted invalid graph")
			}
		})
	}
}
func TestConditionOutputReferencesMustBeUpstreamTasks(t *testing.T) {
	for _, id := range []string{"code", "missing", "start", "choice"} {
		t.Run(id, func(t *testing.T) {
			graph := sampleGraph()
			graph.Nodes[1].Cases[0].When = Predicate{Path: "nodes." + id + ".ok", Op: "eq", Value: json.RawMessage(`true`)}
			if err := graph.Validate(); err == nil {
				t.Fatal("accepted future, missing or non-task output reference")
			}
		})
	}
	graph := sampleGraph()
	graph.Nodes[3].Next = []string{"sibling-choice"}
	graph.Nodes = append(graph.Nodes, Node{ID: "sibling-choice", Type: "condition", Cases: []Branch{{When: Predicate{Path: "nodes.review.ok", Op: "eq", Value: json.RawMessage(`true`)}, Target: "accepted"}}, Default: "rejected"}, Node{ID: "accepted", Type: "task", Next: []string{"join"}}, Node{ID: "rejected", Type: "task", Next: []string{"join"}})
	if err := graph.Validate(); err == nil {
		t.Fatal("accepted sibling output with timing-dependent routing")
	}
}

func TestConditionAfterJoinIsIndependentOfBranchCompletionOrder(t *testing.T) {
	graph := sampleGraph()
	graph.Nodes[5].Next = []string{"after-join"}
	graph.Nodes = append(graph.Nodes, Node{ID: "after-join", Type: "condition", Cases: []Branch{{When: Predicate{Path: "nodes.code.ok", Op: "eq", Value: json.RawMessage(`true`)}, Target: "accepted"}}, Default: "rejected"}, Node{ID: "accepted", Type: "task", Next: []string{"end"}}, Node{ID: "rejected", Type: "task", Next: []string{"end"}})
	for _, order := range [][]string{{"code", "review"}, {"review", "code"}} {
		run, err := Start(graph, json.RawMessage(`{"priority":"high"}`))
		if err != nil {
			t.Fatal(err)
		}
		for _, id := range order {
			event(t, run, id, "start", nil)
			event(t, run, id, "succeed", json.RawMessage(`{"ok":true}`))
		}
		if run.Nodes["accepted"].Status != "ready" || run.Nodes["rejected"].Status != "skipped" {
			t.Fatal("branch order changed route")
		}
	}
}

func TestCancelDoesNotAcceptLateCompletion(t *testing.T) {
	run, err := Start(sampleGraph(), json.RawMessage(`{"priority":"high"}`))
	if err != nil {
		t.Fatal(err)
	}
	event(t, run, "code", "start", nil)
	if err := run.Apply(Action{Type: "cancel"}); err != nil {
		t.Fatal(err)
	}
	if run.Status != "cancelled" || run.Nodes["code"].Status != "cancelled" {
		t.Fatal("not cancelled")
	}
	if err := run.Apply(Action{Type: "succeed", NodeID: "code", Attempt: 1}); err == nil {
		t.Fatal("cancelled run accepted result")
	}
}
