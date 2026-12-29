package handler

import (
	"encoding/json"
	"strings"
	"testing"

	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestAgentGitLabMergePermissionValidation(t *testing.T) {
	base := AgentGitLabMergePermission{ConnectionID: "019bb790-5261-7000-8000-000000000001", ProjectPath: "group/subgroup/repo", TargetBranches: []string{"main", "release/v1"}}
	for _, tc := range []struct {
		name  string
		edit  func(*AgentGitLabMergePermission)
		valid bool
	}{
		{"nested path and slash branch", func(*AgentGitLabMergePermission) {}, true},
		{"UUID", func(p *AgentGitLabMergePermission) { p.ConnectionID = "wrong" }, false},
		{"missing namespace", func(p *AgentGitLabMergePermission) { p.ProjectPath = "repo" }, false},
		{"URL", func(p *AgentGitLabMergePermission) { p.ProjectPath = "https://git.test/group/repo" }, false},
		{"project traversal", func(p *AgentGitLabMergePermission) { p.ProjectPath = "group/../repo" }, false},
		{"query", func(p *AgentGitLabMergePermission) { p.ProjectPath = "group/repo?admin=1" }, false},
		{"escaped traversal", func(p *AgentGitLabMergePermission) { p.ProjectPath = "group/%2e%2e/repo" }, false},
		{"project wildcard", func(p *AgentGitLabMergePermission) { p.ProjectPath = "group/*" }, false},
		{"empty branches", func(p *AgentGitLabMergePermission) { p.TargetBranches = nil }, false},
		{"branch wildcard", func(p *AgentGitLabMergePermission) { p.TargetBranches = []string{"release/*"} }, false},
		{"branch traversal", func(p *AgentGitLabMergePermission) { p.TargetBranches = []string{"../main"} }, false},
		{"branch query", func(p *AgentGitLabMergePermission) { p.TargetBranches = []string{"main?x=1"} }, false},
		{"duplicate branch", func(p *AgentGitLabMergePermission) { p.TargetBranches = []string{"main", "main"} }, false},
		{"branch whitespace", func(p *AgentGitLabMergePermission) { p.TargetBranches = []string{" main"} }, false},
		{"branch oversized", func(p *AgentGitLabMergePermission) { p.TargetBranches = []string{strings.Repeat("a", 256)} }, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := base
			tc.edit(&p)
			if got := validateAgentGitLabMergePermissions([]AgentGitLabMergePermission{p}) == nil; got != tc.valid {
				t.Fatalf("valid=%t want %t", got, tc.valid)
			}
		})
	}
	if err := validateAgentGitLabMergePermissions(nil); err != nil {
		t.Fatal(err)
	}
	if err := validateAgentGitLabMergePermissions([]AgentGitLabMergePermission{base, base}); err == nil {
		t.Fatal("accepted duplicate scopes")
	}
	if err := validateAgentGitLabMergePermissions(make([]AgentGitLabMergePermission, 51)); err == nil {
		t.Fatal("accepted oversized scope list")
	}
}

func TestAgentGitLabMergePermissionJSONFlags(t *testing.T) {
	for _, tc := range []struct {
		body  string
		valid bool
	}{
		{`{"allow_squash":true,"allow_remove_source_branch":false}`, true},
		{`{}`, true},
		{`{"allow_squash":null}`, false},
		{`{"allow_squash":"true"}`, false},
		{`{"allow_remove_source_branch":1}`, false},
		{`null`, false},
	} {
		var p AgentGitLabMergePermission
		if got := json.Unmarshal([]byte(tc.body), &p) == nil; got != tc.valid {
			t.Errorf("%s valid=%t want %t", tc.body, got, tc.valid)
		}
	}
}

func TestAgentGitLabMergePermissionScope(t *testing.T) {
	base := db.AgentGitlabMergePermission{ProjectPath: "group/subgroup/repo", TargetBranches: []string{"main", "release/v1"}}
	for _, tc := range []struct {
		name, project, branch                          string
		squash, remove, allowSquash, allowRemove, want bool
	}{
		{"default flags", "group/subgroup/repo", "main", false, false, false, false, true},
		{"slash branch", "group/subgroup/repo", "release/v1", false, false, false, false, true},
		{"project exact", "group/repo", "main", false, false, false, false, false},
		{"branch exact", "group/subgroup/repo", "release/v2", false, false, false, false, false},
		{"squash denied", "group/subgroup/repo", "main", true, false, false, false, false},
		{"remove denied", "group/subgroup/repo", "main", false, true, false, false, false},
		{"squash allowed", "group/subgroup/repo", "main", true, false, true, false, true},
		{"remove allowed", "group/subgroup/repo", "main", false, true, false, true, true},
		{"both allowed", "group/subgroup/repo", "main", true, true, true, true, true},
		{"remove independent", "group/subgroup/repo", "main", true, true, true, false, false},
		{"allowed flags do not force options", "group/subgroup/repo", "main", false, false, true, true, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := base
			p.AllowSquash = tc.allowSquash
			p.AllowRemoveSourceBranch = tc.allowRemove
			if got := agentGitLabPermissionMatches(p, tc.project, tc.branch, tc.squash, tc.remove); got != tc.want {
				t.Fatalf("match=%t want %t", got, tc.want)
			}
		})
	}
}
