package handler

import (
	"encoding/json"
	"fmt"
	"strings"
	"unicode"

	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type AgentGitLabMergePermission struct {
	ConnectionID            string   `json:"connection_id"`
	ProjectPath             string   `json:"project_path"`
	TargetBranches          []string `json:"target_branches"`
	AllowSquash             bool     `json:"allow_squash"`
	AllowRemoveSourceBranch bool     `json:"allow_remove_source_branch"`
}

func (p *AgentGitLabMergePermission) UnmarshalJSON(data []byte) error {
	type permission AgentGitLabMergePermission
	var decoded permission
	if err := json.Unmarshal(data, &decoded); err != nil {
		return err
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(data, &fields); err != nil {
		return err
	}
	if fields == nil {
		return fmt.Errorf("permission must be an object")
	}
	for _, key := range []string{"allow_squash", "allow_remove_source_branch"} {
		if raw, ok := fields[key]; ok && string(raw) != "true" && string(raw) != "false" {
			return fmt.Errorf("%s must be a boolean", key)
		}
	}
	*p = AgentGitLabMergePermission(decoded)
	return nil
}

func validateAgentGitLabMergePermissions(permissions []AgentGitLabMergePermission) error {
	if len(permissions) > 50 {
		return fmt.Errorf("permissions must contain at most 50 entries")
	}
	seen := map[string]bool{}
	for _, p := range permissions {
		id, err := util.ParseUUID(p.ConnectionID)
		if err != nil || !id.Valid {
			return fmt.Errorf("connection_id must be a UUID")
		}
		if !validGitLabPermissionProject(p.ProjectPath) {
			return fmt.Errorf("project_path must be an exact namespace/project path")
		}
		key := fmt.Sprintf("%x/%s", id.Bytes, p.ProjectPath)
		if seen[key] {
			return fmt.Errorf("duplicate connection_id and project_path")
		}
		seen[key] = true
		if len(p.TargetBranches) == 0 || len(p.TargetBranches) > 50 {
			return fmt.Errorf("target_branches must contain 1 to 50 exact branch names")
		}
		branches := map[string]bool{}
		for _, branch := range p.TargetBranches {
			if !validGitLabPermissionBranch(branch) || branches[branch] {
				return fmt.Errorf("target_branches must contain unique exact branch names without wildcards")
			}
			branches[branch] = true
		}
	}
	return nil
}

func validGitLabPermissionProject(project string) bool {
	if len(project) > 512 || len(strings.Split(project, "/")) < 2 {
		return false
	}
	for _, part := range strings.Split(project, "/") {
		if part == "" || part == "." || part == ".." || strings.Contains(part, "..") {
			return false
		}
		for _, c := range part {
			if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '_' || c == '-' || c == '.') {
				return false
			}
		}
	}
	return true
}

func validGitLabPermissionBranch(branch string) bool {
	if branch == "" || len(branch) > 255 || branch == "@" || strings.ContainsAny(branch, "~^:?*[\\%#") || strings.Contains(branch, "..") || strings.Contains(branch, "@{") || strings.HasSuffix(branch, ".") {
		return false
	}
	for _, c := range branch {
		if unicode.IsSpace(c) || unicode.IsControl(c) {
			return false
		}
	}
	for _, part := range strings.Split(branch, "/") {
		if part == "" || strings.HasPrefix(part, ".") || strings.HasSuffix(part, ".lock") {
			return false
		}
	}
	return true
}

func agentGitLabPermissionMatches(p db.AgentGitlabMergePermission, project, branch string, squash, removeSourceBranch bool) bool {
	if p.ProjectPath != project || squash && !p.AllowSquash || removeSourceBranch && !p.AllowRemoveSourceBranch {
		return false
	}
	for _, allowed := range p.TargetBranches {
		if allowed == branch {
			return true
		}
	}
	return false
}
