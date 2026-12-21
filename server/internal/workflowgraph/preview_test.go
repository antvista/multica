package workflowgraph

import (
	"encoding/json"
	"reflect"
	"testing"
)

func TestPreviewOnlyCompletesExplicitMockResultsAndPreservesGraph(t *testing.T) {
	graph := sampleGraph()
	original, _ := json.Marshal(graph)
	preview, err := Preview(graph, json.RawMessage(`{"priority":"high"}`), map[string]MockResult{"code": {Output: json.RawMessage(`{"ok":true}`)}})
	if err != nil {
		t.Fatal(err)
	}
	if preview.Nodes["code"].Status != "succeeded" || preview.Nodes["review"].Status != "ready" || preview.Nodes["join"].Status != "pending" || preview.Status != "active" {
		t.Fatal("missing mock result was assumed successful")
	}
	after, _ := json.Marshal(graph)
	if !reflect.DeepEqual(original, after) {
		t.Fatal("preview changed graph")
	}
	complete, err := Preview(graph, json.RawMessage(`{"priority":"high"}`), map[string]MockResult{"code": {Output: json.RawMessage(`{}`)}, "review": {Output: json.RawMessage(`{}`)}})
	if err != nil || complete.Status != "succeeded" {
		t.Fatalf("ALL result %v %v", complete, err)
	}
	failed, err := Preview(graph, json.RawMessage(`{"priority":"high"}`), map[string]MockResult{"code": {Output: json.RawMessage(`{}`)}, "review": {Error: "test failed"}})
	if err != nil || failed.Status != "blocked" || failed.Nodes["join"].Status != "pending" {
		t.Fatal("failed mock did not block ALL")
	}
}
func TestPreviewDoesNotInjectUnreachableMockOutputs(t *testing.T) {
	graph := sampleGraph()
	graph.Nodes[5].Next = []string{"after"}
	graph.Nodes = append(graph.Nodes, Node{ID: "after", Type: "condition", Cases: []Branch{{When: Predicate{Path: "nodes.code.ok", Op: "eq", Value: json.RawMessage(`true`)}, Target: "yes"}}, Default: "no"}, Node{ID: "yes", Type: "task", Next: []string{"end"}}, Node{ID: "no", Type: "task", Next: []string{"end"}})
	preview, err := Preview(graph, json.RawMessage(`{"priority":"high"}`), map[string]MockResult{"code": {Output: json.RawMessage(`{"ok":true}`)}})
	if err != nil || preview.Nodes["after"].Status != "pending" {
		t.Fatal("condition ran before ALL results were available")
	}
	preview, err = Preview(graph, json.RawMessage(`{"priority":"high"}`), map[string]MockResult{"code": {Output: json.RawMessage(`{"ok":true}`)}, "review": {Output: json.RawMessage(`{}`)}})
	if err != nil || preview.Nodes["yes"].Status != "ready" || preview.Nodes["no"].Status != "skipped" {
		t.Fatal("upstream mock route incorrect")
	}
	if _, err := Preview(graph, json.RawMessage(`{}`), map[string]MockResult{"not-a-node": {Output: json.RawMessage(`{}`)}}); err == nil {
		t.Fatal("accepted unknown mocked node")
	}
}
