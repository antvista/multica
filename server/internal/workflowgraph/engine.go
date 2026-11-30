// Package workflowgraph implements deterministic control flow independently of
// issue status handoffs and agent task dispatch.
package workflowgraph

import (
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"regexp"
	"strings"
)

type Predicate struct {
	Path  string          `json:"path"`
	Op    string          `json:"op"`
	Value json.RawMessage `json:"value,omitempty"`
}
type Branch struct {
	When   Predicate `json:"when"`
	Target string    `json:"target"`
}
type Node struct {
	ID      string   `json:"id"`
	Type    string   `json:"type"`
	Label   string   `json:"label,omitempty"`
	Next    []string `json:"next,omitempty"`
	Cases   []Branch `json:"cases,omitempty"`
	Default string   `json:"default,omitempty"`
}
type Graph struct {
	Version int    `json:"version"`
	Entry   string `json:"entry"`
	Nodes   []Node `json:"nodes"`
}
type AttemptRecord struct {
	Attempt int             `json:"attempt"`
	Status  string          `json:"status"`
	Output  json.RawMessage `json:"output,omitempty"`
	Error   string          `json:"error,omitempty"`
}
type NodeState struct {
	History []AttemptRecord `json:"history,omitempty"`
	Status  string          `json:"status"`
	Attempt int             `json:"attempt"`
	Output  json.RawMessage `json:"output,omitempty"`
	Error   string          `json:"error,omitempty"`
	Route   []string        `json:"route,omitempty"`
}
type Run struct {
	Graph  Graph                `json:"graph"`
	Input  json.RawMessage      `json:"input"`
	Status string               `json:"status"`
	Nodes  map[string]NodeState `json:"nodes"`
}
type Action struct {
	Type    string          `json:"type"`
	NodeID  string          `json:"node_id,omitempty"`
	Attempt int             `json:"attempt,omitempty"`
	Output  json.RawMessage `json:"output,omitempty"`
	Error   string          `json:"error,omitempty"`
}

var identifier = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9_-]{0,63}$`)

func (n Node) targets() []string {
	if n.Type != "condition" {
		return n.Next
	}
	out := make([]string, 0, len(n.Cases)+1)
	for _, branch := range n.Cases {
		out = append(out, branch.Target)
	}
	return append(out, n.Default)
}

func (g Graph) Validate() error {
	if g.Version != 1 || len(g.Nodes) == 0 || len(g.Nodes) > 100 {
		return errors.New("graph version must be 1 and contain 1..100 nodes")
	}
	nodes := map[string]Node{}
	parents := map[string]int{}
	starts, ends := 0, 0
	for _, n := range g.Nodes {
		if !identifier.MatchString(n.ID) || len(n.Label) > 256 {
			return fmt.Errorf("invalid node %q", n.ID)
		}
		if _, exists := nodes[n.ID]; exists {
			return fmt.Errorf("duplicate node %s", n.ID)
		}
		nodes[n.ID] = n
		switch n.Type {
		case "start":
			starts++
			if n.ID != g.Entry || len(n.Next) != 1 {
				return errors.New("start must be entry with one successor")
			}
		case "end":
			ends++
			if len(n.Next) != 0 {
				return errors.New("end cannot have successors")
			}
		case "task", "join":
			if len(n.Next) != 1 {
				return errors.New("task and join need one successor")
			}
		case "fork":
			if len(n.Next) < 2 || len(n.Next) > 16 {
				return errors.New("fork needs 2..16 branches")
			}
		case "condition":
			if len(n.Next) != 0 || len(n.Cases) == 0 || len(n.Cases) > 16 || n.Default == "" {
				return errors.New("condition needs ordered cases and a default")
			}
			for _, b := range n.Cases {
				p := b.When
				parts := strings.Split(p.Path, ".")
				if len(parts) < 2 || len(parts) > 10 || (parts[0] != "input" && parts[0] != "nodes") {
					return errors.New("condition path must address input or node output")
				}
				for _, part := range parts {
					if !identifier.MatchString(part) {
						return errors.New("invalid condition path")
					}
				}
				switch p.Op {
				case "eq", "ne", "gt", "gte", "lt", "lte":
					var v any
					if json.Unmarshal(p.Value, &v) != nil {
						return errors.New("condition value required")
					}
					switch v.(type) {
					case nil, bool, string, float64:
					default:
						return errors.New("condition value must be scalar")
					}
					if p.Op != "eq" && p.Op != "ne" {
						if _, ok := v.(float64); !ok {
							return errors.New("ordered comparisons need a number")
						}
					}
				case "exists":
					if len(p.Value) > 0 {
						return errors.New("exists takes no value")
					}
				default:
					return errors.New("unknown condition operator")
				}
			}
		default:
			return errors.New("unknown node type")
		}
		if n.Type != "condition" && (len(n.Cases) > 0 || n.Default != "") {
			return errors.New("only conditions accept cases")
		}
	}
	if starts != 1 || ends != 1 {
		return errors.New("graph needs exactly one start and one end")
	}
	for _, n := range g.Nodes {
		seen := map[string]bool{}
		for _, target := range n.targets() {
			if _, ok := nodes[target]; !ok {
				return fmt.Errorf("missing target %s", target)
			}
			if seen[target] {
				return errors.New("duplicate target")
			}
			seen[target] = true
			parents[target]++
		}
	}
	if parents[g.Entry] != 0 {
		return errors.New("entry cannot have predecessors")
	}
	for _, n := range g.Nodes {
		if n.ID != g.Entry && parents[n.ID] == 0 {
			return errors.New("unreachable node")
		}
		if parents[n.ID] > 1 && n.Type != "join" && n.Type != "end" {
			return errors.New("multiple predecessors require an ALL join")
		}
	}
	colors := map[string]int{}
	var visit func(string) error
	visit = func(id string) error {
		if colors[id] == 1 {
			return errors.New("cycles are not supported")
		}
		if colors[id] == 2 {
			return nil
		}
		colors[id] = 1
		for _, target := range nodes[id].targets() {
			if err := visit(target); err != nil {
				return err
			}
		}
		colors[id] = 2
		return nil
	}
	if err := visit(g.Entry); err != nil {
		return err
	}
	if len(colors) != len(nodes) {
		return errors.New("all nodes must be reachable")
	}
	for _, n := range g.Nodes {
		for _, branch := range n.Cases {
			parts := strings.Split(branch.When.Path, ".")
			if parts[0] != "nodes" {
				continue
			}
			referenced, exists := nodes[parts[1]]
			if len(parts) < 3 || !exists || referenced.Type != "task" || referenced.ID == n.ID {
				return errors.New("condition output must refer to an upstream task")
			}
			seen := map[string]bool{}
			var reaches func(string) bool
			reaches = func(id string) bool {
				if id == n.ID {
					return true
				}
				if seen[id] {
					return false
				}
				seen[id] = true
				for _, target := range nodes[id].targets() {
					if reaches(target) {
						return true
					}
				}
				return false
			}
			if !reaches(referenced.ID) {
				return errors.New("condition cannot read a sibling or future task output")
			}
		}
	}
	return nil
}

func jsonObject(raw json.RawMessage) error {
	if len(raw) > 65536 {
		return errors.New("JSON object exceeds 64 KiB")
	}
	var object map[string]any
	if json.Unmarshal(raw, &object) != nil || object == nil {
		return errors.New("expected a JSON object")
	}
	return nil
}
func Start(graph Graph, input json.RawMessage) (*Run, error) {
	if err := graph.Validate(); err != nil {
		return nil, err
	}
	if len(input) == 0 {
		input = json.RawMessage(`{}`)
	}
	if err := jsonObject(input); err != nil {
		return nil, err
	}
	raw, err := json.Marshal(graph)
	if err != nil {
		return nil, err
	}
	var snapshot Graph
	if err := json.Unmarshal(raw, &snapshot); err != nil {
		return nil, err
	}
	r := &Run{Graph: snapshot, Input: append(json.RawMessage(nil), input...), Status: "active", Nodes: map[string]NodeState{}}
	for _, n := range graph.Nodes {
		r.Nodes[n.ID] = NodeState{Status: "pending", Attempt: 1}
	}
	r.advance()
	return r, nil
}
func (r *Run) Apply(a Action) error {
	if r.Status == "succeeded" || r.Status == "cancelled" {
		return errors.New("run is terminal")
	}
	if a.Type == "cancel" {
		r.Status = "cancelled"
		for id, s := range r.Nodes {
			if s.Status == "pending" || s.Status == "ready" || s.Status == "running" {
				s.Status = "cancelled"
				r.Nodes[id] = s
			}
		}
		return nil
	}
	var node *Node
	for i := range r.Graph.Nodes {
		if r.Graph.Nodes[i].ID == a.NodeID {
			node = &r.Graph.Nodes[i]
			break
		}
	}
	if node == nil || node.Type != "task" {
		return errors.New("action needs a task node")
	}
	s, ok := r.Nodes[a.NodeID]
	if !ok || s.Attempt != a.Attempt {
		return errors.New("node attempt changed")
	}
	switch a.Type {
	case "start":
		if s.Status != "ready" {
			return errors.New("node is not ready")
		}
		s.Status = "running"
	case "succeed":
		if s.Status != "running" {
			return errors.New("node is not running")
		}
		if len(a.Output) == 0 {
			a.Output = json.RawMessage(`{}`)
		}
		if err := jsonObject(a.Output); err != nil {
			return err
		}
		s.Status = "succeeded"
		s.Output = append(json.RawMessage(nil), a.Output...)
		s.Route = node.Next
	case "fail":
		if s.Status != "running" {
			return errors.New("node is not running")
		}
		if len(a.Error) > 2000 {
			return errors.New("failure reason too long")
		}
		s.Status = "failed"
		s.Error = a.Error
	case "retry":
		if s.Status != "failed" {
			return errors.New("only a failed node may be retried")
		}
		s = NodeState{Status: "ready", Attempt: s.Attempt + 1, History: s.History}
	default:
		return errors.New("unknown node action")
	}
	if a.Type == "succeed" || a.Type == "fail" {
		s.History = append(s.History, AttemptRecord{Attempt: s.Attempt, Status: s.Status, Output: s.Output, Error: s.Error})
	}
	r.Nodes[a.NodeID] = s
	r.advance()
	return nil
}
func (r *Run) matches(p Predicate) bool {
	var input any
	_ = json.Unmarshal(r.Input, &input)
	outputs := map[string]any{}
	for id, s := range r.Nodes {
		if s.Status == "succeeded" && len(s.Output) > 0 {
			var output any
			_ = json.Unmarshal(s.Output, &output)
			outputs[id] = output
		}
	}
	var value any = map[string]any{"input": input, "nodes": outputs}
	found := true
	for _, part := range strings.Split(p.Path, ".") {
		object, ok := value.(map[string]any)
		if !ok {
			found = false
			break
		}
		value, ok = object[part]
		if !ok {
			found = false
			break
		}
	}
	if p.Op == "exists" {
		return found
	}
	if !found {
		return false
	}
	var expected any
	_ = json.Unmarshal(p.Value, &expected)
	switch p.Op {
	case "eq":
		return reflect.DeepEqual(value, expected)
	case "ne":
		return !reflect.DeepEqual(value, expected)
	}
	a, ok := value.(float64)
	b, ok2 := expected.(float64)
	if !ok || !ok2 {
		return false
	}
	switch p.Op {
	case "gt":
		return a > b
	case "gte":
		return a >= b
	case "lt":
		return a < b
	case "lte":
		return a <= b
	}
	return false
}
func contains(values []string, id string) bool {
	for _, v := range values {
		if v == id {
			return true
		}
	}
	return false
}
func (r *Run) advance() {
	parents := map[string][]string{}
	for _, n := range r.Graph.Nodes {
		for _, target := range n.targets() {
			parents[target] = append(parents[target], n.ID)
		}
	}
	for progress := true; progress; {
		progress = false
		for _, n := range r.Graph.Nodes {
			s := r.Nodes[n.ID]
			if s.Status != "pending" {
				continue
			}
			settled, active := true, n.ID == r.Graph.Entry
			for _, id := range parents[n.ID] {
				p := r.Nodes[id]
				if p.Status != "succeeded" && p.Status != "skipped" {
					settled = false
					break
				}
				if p.Status == "succeeded" && contains(p.Route, n.ID) {
					active = true
				}
			}
			if !settled {
				continue
			}
			progress = true
			if !active {
				s.Status = "skipped"
			} else if n.Type == "task" {
				s.Status = "ready"
			} else {
				s.Status = "succeeded"
				s.Route = n.Next
				if n.Type == "condition" {
					destination := n.Default
					for _, branch := range n.Cases {
						if r.matches(branch.When) {
							destination = branch.Target
							break
						}
					}
					s.Route = []string{destination}
				}
			}
			r.Nodes[n.ID] = s
		}
	}
	r.Status = "active"
	for _, s := range r.Nodes {
		if s.Status == "failed" {
			r.Status = "blocked"
			return
		}
	}
	for _, n := range r.Graph.Nodes {
		if n.Type == "end" && r.Nodes[n.ID].Status == "succeeded" {
			r.Status = "succeeded"
		}
	}
}
