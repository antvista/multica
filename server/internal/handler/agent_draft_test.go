package handler

import (
	"encoding/json"
	"errors"
	"testing"
)

func TestAgentDraftIntent(t *testing.T) {
	cases := []struct {
		name    string
		payload string
		draft   bool
		code    string
	}{
		{"omitted", `{"name":"Engineer"}`, false, ""},
		{"ordinary runtime", `{"save_as_draft":false,"runtime_id":"runtime-1"}`, false, ""},
		{"ordinary execution config", `{"save_as_draft":false,"model":"codex","custom_args":["--option"]}`, false, ""},
		{"ordinary missing runtime", `{"save_as_draft":false}`, false, ""},
		{"explicit draft", `{"save_as_draft":true}`, true, ""},
		{"uppercase intent", `{"SAVE_AS_DRAFT":true}`, true, ""},
		{"uppercase runtime", `{"save_as_draft":true,"RUNTIME_ID":null}`, false, "agent_draft_runtime_conflict"},
		{"uppercase model", `{"save_as_draft":true,"MODEL":"codex"}`, false, "agent_draft_execution_config_not_allowed"},
		{"ambiguous model", `{"save_as_draft":true,"MODEL":"codex","model":""}`, false, "agent_draft_execution_config_not_allowed"},
		{"ambiguous intent", `{"save_as_draft":true,"SAVE_AS_DRAFT":false}`, false, "agent_draft_invalid_intent"},
		{"uppercase empty fields", `{"save_as_draft":true,"MODEL":"","MCP_CONFIG":{}}`, true, ""},
		{"draft config", `{"save_as_draft":true,"name":"Engineer","instructions":"Read only","permission_mode":"private"}`, true, ""},
		{"null intent", `{"save_as_draft":null}`, false, "agent_draft_invalid_intent"},
		{"string intent", `{"save_as_draft":"true"}`, false, "agent_draft_invalid_intent"},
		{"numeric intent", `{"save_as_draft":1}`, false, "agent_draft_invalid_intent"},
		{"array intent", `{"save_as_draft":[]}`, false, "agent_draft_invalid_intent"},
		{"object intent", `{"save_as_draft":{}}`, false, "agent_draft_invalid_intent"},
		{"empty runtime", `{"save_as_draft":true,"runtime_id":""}`, false, "agent_draft_runtime_conflict"},
		{"null runtime", `{"save_as_draft":true,"runtime_id":null}`, false, "agent_draft_runtime_conflict"},
		{"runtime supplied", `{"save_as_draft":true,"runtime_id":"runtime-1"}`, false, "agent_draft_runtime_conflict"},
		{"malformed runtime type", `{"save_as_draft":true,"runtime_id":false}`, false, "agent_draft_runtime_conflict"},
		{"intent error priority", `{"save_as_draft":null,"runtime_id":"runtime-1","model":"codex"}`, false, "agent_draft_invalid_intent"},
		{"runtime error priority", `{"save_as_draft":true,"runtime_id":null,"model":"codex"}`, false, "agent_draft_runtime_conflict"},
		{"empty execution fields", `{"save_as_draft":true,"runtime_config":{},"custom_env":null,"custom_args":[],"mcp_config":{},"model":"","thinking_level":null,"service_tier":"","composio_toolkit_allowlist":[],"skill_ids":[],"conversation_starters":[]}`, true, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var raw map[string]json.RawMessage
			if err := json.Unmarshal([]byte(tc.payload), &raw); err != nil {
				t.Fatal(err)
			}
			assertAgentDraftValidation(t, raw, tc.draft, tc.code)
		})
	}
	t.Run("nil fields", func(t *testing.T) {
		assertAgentDraftValidation(t, nil, false, "")
	})
	t.Run("malformed raw intent", func(t *testing.T) {
		assertAgentDraftValidation(t, map[string]json.RawMessage{
			"save_as_draft": json.RawMessage(`tru`),
		}, false, "agent_draft_invalid_intent")
	})
}

func TestAgentDraftExecutionFields(t *testing.T) {
	groups := []struct {
		fields []string
		cases  []struct {
			value   string
			allowed bool
		}
	}{
		{
			fields: []string{"runtime_config", "custom_env", "mcp_config"},
			cases: []struct {
				value   string
				allowed bool
			}{
				{`null`, true},
				{`{}`, true},
				{` { } `, true},
				{`{"key":"value"}`, false},
				{`{"key":null}`, false},
				{`[]`, false},
				{`""`, false},
				{`0`, false},
				{`false`, false},
				{`tru`, false},
			},
		},
		{
			fields: []string{"custom_args", "composio_toolkit_allowlist", "skill_ids", "conversation_starters"},
			cases: []struct {
				value   string
				allowed bool
			}{
				{`null`, true},
				{`[]`, true},
				{` [ ] `, true},
				{`["value"]`, false},
				{`[null]`, false},
				{`{}`, false},
				{`""`, false},
				{`0`, false},
				{`false`, false},
				{`tru`, false},
			},
		},
		{
			fields: []string{"model", "thinking_level", "service_tier"},
			cases: []struct {
				value   string
				allowed bool
			}{
				{`null`, true},
				{`""`, true},
				{` "" `, true},
				{`"value"`, false},
				{`" "`, false},
				{`[]`, false},
				{`{}`, false},
				{`0`, false},
				{`false`, false},
				{`tru`, false},
			},
		},
	}
	for _, group := range groups {
		for _, field := range group.fields {
			for _, tc := range group.cases {
				t.Run(field+"/"+tc.value, func(t *testing.T) {
					raw := map[string]json.RawMessage{
						"save_as_draft": json.RawMessage(`true`),
						field:           json.RawMessage(tc.value),
					}
					if tc.allowed {
						assertAgentDraftValidation(t, raw, true, "")
					} else {
						assertAgentDraftValidation(t, raw, false, "agent_draft_execution_config_not_allowed")
					}
				})
			}
		}
	}
}

func assertAgentDraftValidation(t *testing.T, raw map[string]json.RawMessage, wantDraft bool, wantCode string) {
	t.Helper()
	draft, err := validateAgentDraftRequest(raw)
	if wantCode == "" {
		if err != nil || draft != wantDraft {
			t.Fatalf("want draft=%v without error, got draft=%v err=%v", wantDraft, draft, err)
		}
		return
	}
	var detail *agentDraftRequestError
	if !errors.As(err, &detail) || detail.ReasonCode != wantCode {
		t.Fatalf("want reason=%s, got draft=%v err=%v", wantCode, draft, err)
	}
	if draft || detail.Message == "" || detail.Error() != detail.Message {
		t.Fatalf("invalid refusal: draft=%v detail=%+v", draft, detail)
	}
}
