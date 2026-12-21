package handler

import (
	"encoding/json"
	"strings"
)

type agentDraftRequestError struct {
	ReasonCode string
	Message    string
}

func (e *agentDraftRequestError) Error() string { return e.Message }

func validateAgentDraftRequest(rawFields map[string]json.RawMessage) (bool, error) {
	fail := func(code, message string) (bool, error) {
		return false, &agentDraftRequestError{ReasonCode: code, Message: message}
	}
	lookup := func(name string) (json.RawMessage, int) {
		var value json.RawMessage
		count := 0
		for key, raw := range rawFields {
			if strings.EqualFold(key, name) {
				value = raw
				count++
			}
		}
		return value, count
	}
	raw, count := lookup("save_as_draft")
	if count == 0 {
		return false, nil
	}
	if count > 1 {
		return fail("agent_draft_invalid_intent", "ambiguous save_as_draft fields")
	}
	var value any
	if err := json.Unmarshal(raw, &value); err != nil {
		return fail("agent_draft_invalid_intent", "save_as_draft must be a boolean")
	}
	draft, ok := value.(bool)
	if !ok {
		return fail("agent_draft_invalid_intent", "save_as_draft must be a boolean")
	}
	if !draft {
		return false, nil
	}
	if _, count := lookup("runtime_id"); count > 0 {
		return fail("agent_draft_runtime_conflict", "omit runtime_id when saving an Agent draft")
	}
	fields := []struct {
		name string
		kind string
	}{
		{"runtime_config", "object"}, {"custom_env", "object"}, {"mcp_config", "object"},
		{"custom_args", "array"}, {"composio_toolkit_allowlist", "array"},
		{"skill_ids", "array"}, {"conversation_starters", "array"},
		{"model", "string"}, {"thinking_level", "string"}, {"service_tier", "string"},
	}
	for _, field := range fields {
		raw, count := lookup(field.name)
		if count == 0 {
			continue
		}
		if count > 1 {
			return fail("agent_draft_execution_config_not_allowed", "ambiguous draft field: "+field.name)
		}
		var value any
		if err := json.Unmarshal(raw, &value); err != nil {
			return fail("agent_draft_execution_config_not_allowed", "invalid draft field: "+field.name)
		}
		if value == nil {
			continue
		}
		empty := false
		switch field.kind {
		case "object":
			v, ok := value.(map[string]any)
			empty = ok && len(v) == 0
		case "array":
			v, ok := value.([]any)
			empty = ok && len(v) == 0
		case "string":
			v, ok := value.(string)
			empty = ok && v == ""
		}
		if !empty {
			return fail("agent_draft_execution_config_not_allowed", field.name+" must be empty or omitted when saving an Agent draft")
		}
	}
	return true, nil
}
