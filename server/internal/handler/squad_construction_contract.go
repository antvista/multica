package handler

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strings"
	"unicode/utf8"

	"github.com/multica-ai/multica/server/internal/util"
)

type constructionScope struct {
	Kind string `json:"kind"`
	ID   string `json:"id"`
}
type constructionAgentChoice struct {
	Kind         string   `json:"kind"`
	AgentID      string   `json:"agent_id,omitempty"`
	MemberID     string   `json:"member_id,omitempty"`
	Name         string   `json:"name,omitempty"`
	Description  string   `json:"description,omitempty"`
	Instructions string   `json:"instructions,omitempty"`
	RuntimeID    string   `json:"runtime_id,omitempty"`
	Model        string   `json:"model,omitempty"`
	SkillIDs     []string `json:"skill_ids,omitempty"`
}

func (a *constructionAgentChoice) UnmarshalJSON(data []byte) error {
	type plain constructionAgentChoice
	var value plain
	if err := json.Unmarshal(data, &value); err != nil {
		return err
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(data, &fields); err != nil {
		return err
	}
	allowed := map[string]bool{"kind": true}
	switch value.Kind {
	case "existing_agent":
		allowed["agent_id"] = true
	case "member":
		allowed["member_id"] = true
	case "new_agent":
		for _, key := range []string{"name", "description", "instructions", "runtime_id", "model", "skill_ids"} {
			allowed[key] = true
		}
	default:
		return fmt.Errorf("invalid construction agent kind")
	}
	for key := range fields {
		if !allowed[key] {
			return fmt.Errorf("unexpected construction agent field %q", key)
		}
	}
	*a = constructionAgentChoice(value)
	return nil
}

type constructionRole struct {
	ID               string                  `json:"id"`
	Title            string                  `json:"title"`
	Responsibility   string                  `json:"responsibility"`
	Reason           string                  `json:"reason"`
	Deliverables     []string                `json:"deliverables"`
	Acceptance       []string                `json:"acceptance"`
	CollaboratesWith []string                `json:"collaborates_with"`
	Agent            constructionAgentChoice `json:"agent"`
}
type constructionSuggestion struct {
	SchemaVersion int                `json:"schema_version"`
	Source        string             `json:"source"`
	WorkspaceID   string             `json:"workspace_id"`
	Name          string             `json:"name"`
	Objective     string             `json:"objective"`
	Constraints   []string           `json:"constraints"`
	Deliverables  []string           `json:"deliverables"`
	LeaderRoleID  string             `json:"leader_role_id"`
	Roles         []constructionRole `json:"roles"`
}
type constructionConfirmationRequest struct {
	Description     string                 `json:"description,omitempty"`
	ClientRequestID string                 `json:"client_request_id"`
	Scope           constructionScope      `json:"scope"`
	Suggestion      constructionSuggestion `json:"suggestion"`
}
type ConstructionConfirmationResponse struct {
	SquadID         string   `json:"squad_id"`
	AgentIDs        []string `json:"agent_ids"`
	ClientRequestID string   `json:"client_request_id"`
}

// The digest covers the submitted final configuration, never model authority.
func normalizeConstructionConfirmation(req constructionConfirmationRequest, workspaceID string) (constructionConfirmationRequest, string, error) {
	invalid := func() (constructionConfirmationRequest, string, error) {
		return req, "", fmt.Errorf("invalid construction confirmation plan")
	}
	text := func(value *string, max int) bool {
		*value = strings.TrimSpace(*value)
		return *value != "" && utf8.RuneCountInString(*value) <= max
	}
	uuid := func(value *string) bool {
		*value = strings.TrimSpace(*value)
		id, err := util.ParseUUID(*value)
		if err != nil {
			return false
		}
		*value = util.UUIDToString(id)
		return true
	}
	list := func(values *[]string, min, max, limit int) bool {
		if len(*values) < min || len(*values) > max {
			return false
		}
		if *values == nil {
			*values = []string{}
		}
		for i := range *values {
			if !text(&(*values)[i], limit) {
				return false
			}
		}
		return true
	}
	if !text(&req.ClientRequestID, 128) || !uuid(&req.Scope.ID) {
		return invalid()
	}
	if req.Scope.Kind != "workspace" && req.Scope.Kind != "project" && req.Scope.Kind != "squad" {
		return invalid()
	}
	req.Description = strings.TrimSpace(req.Description)
	if utf8.RuneCountInString(req.Description) > 255 {
		return invalid()
	}
	s := &req.Suggestion
	if !uuid(&s.WorkspaceID) || s.WorkspaceID != workspaceID || (req.Scope.Kind == "workspace" && req.Scope.ID != workspaceID) {
		return invalid()
	}
	if s.SchemaVersion != 1 || (s.Source != "template" && s.Source != "model" && s.Source != "manual") {
		return invalid()
	}
	if !text(&s.Name, 200) || !text(&s.Objective, 4096) || !text(&s.LeaderRoleID, 128) || !list(&s.Constraints, 0, 20, 4096) || !list(&s.Deliverables, 0, 20, 4096) || len(s.Roles) < 1 || len(s.Roles) > 12 {
		return invalid()
	}
	roles := map[string]bool{}
	members := map[string]bool{}
	names := map[string]bool{}
	leader := false
	for i := range s.Roles {
		role := &s.Roles[i]
		if !text(&role.ID, 128) || roles[role.ID] || !text(&role.Title, 200) || !text(&role.Responsibility, 4096) || !text(&role.Reason, 4096) || !list(&role.Deliverables, 1, 20, 4096) || !list(&role.Acceptance, 1, 20, 4096) || !list(&role.CollaboratesWith, 0, 20, 128) {
			return invalid()
		}
		roles[role.ID] = true
		a := &role.Agent
		key := ""
		switch a.Kind {
		case "existing_agent", "member":
			if a.Name != "" || a.Description != "" || a.Instructions != "" || a.RuntimeID != "" || a.Model != "" || a.SkillIDs != nil {
				return invalid()
			}
			if a.Kind == "existing_agent" {
				if a.MemberID != "" || !uuid(&a.AgentID) {
					return invalid()
				}
				key = "agent:" + a.AgentID
			} else {
				if a.AgentID != "" || !uuid(&a.MemberID) {
					return invalid()
				}
				key = "member:" + a.MemberID
			}
		case "new_agent":
			if a.AgentID != "" || a.MemberID != "" || !text(&a.Name, 200) || !text(&a.Description, 4096) || !text(&a.Instructions, 32768) || !uuid(&a.RuntimeID) || len(a.SkillIDs) > 20 {
				return invalid()
			}
			if a.Model != "" && !text(&a.Model, 128) {
				return invalid()
			}
			if names[a.Name] {
				return invalid()
			}
			names[a.Name] = true
			skills := map[string]bool{}
			if a.SkillIDs == nil {
				a.SkillIDs = []string{}
			}
			for j := range a.SkillIDs {
				if !uuid(&a.SkillIDs[j]) || skills[a.SkillIDs[j]] {
					return invalid()
				}
				skills[a.SkillIDs[j]] = true
			}
		default:
			return invalid()
		}
		if key != "" {
			if members[key] {
				return invalid()
			}
			members[key] = true
		}
		if role.ID == s.LeaderRoleID {
			if a.Kind == "member" {
				return invalid()
			}
			leader = true
		}
	}
	if !leader {
		return invalid()
	}
	for _, role := range s.Roles {
		seen := map[string]bool{}
		for _, id := range role.CollaboratesWith {
			if !roles[id] || id == role.ID || seen[id] {
				return invalid()
			}
			seen[id] = true
		}
	}
	data, err := json.Marshal(req)
	if err != nil {
		return req, "", err
	}
	sum := sha256.Sum256(data)
	return req, hex.EncodeToString(sum[:]), nil
}
