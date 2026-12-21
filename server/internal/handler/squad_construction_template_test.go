package handler

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestSquadConstructionPolicy(t *testing.T) {
	for _, tc := range []struct {
		role, actor, kind, owner string
		want                     bool
	}{
		{"admin", "u", "workspace", "", true}, {"owner", "u", "workspace", "", true},
		{"member", "u", "project", "u", true}, {"member", "u", "squad", "u", true},
		{"member", "u", "project", "other", false}, {"member", "u", "squad", "other", false},
		{"member", "u", "workspace", "", false}, {"member", "", "project", "", false},
		{"admin", "u", "unknown", "", false},
	} {
		if got := canSuggestSquadConstruction(tc.role, tc.actor, tc.kind, tc.owner); got != tc.want {
			t.Fatalf("policy %+v got %v", tc, got)
		}
	}
}

func TestSquadConstructionTemplate(t *testing.T) {
	for _, template := range []string{"delivery", "data", "general"} {
		for _, locale := range []string{"en", "fr", "ja", "ko", "zh-Hans", "zh-Hant"} {
			t.Run(template+locale, func(t *testing.T) {
				request := squadConstructionSuggestionRequest{Name: "团队", Objective: "修复登录", Template: template, Locale: locale, Constraints: []string{"不得合并"}, Deliverables: []string{"测试报告"}}
				got, err := buildSquadConstructionSuggestion("ws-1", request)
				if err != nil {
					t.Fatal(err)
				}
				if got.Source != "template" || got.WorkspaceID != "ws-1" || got.Objective != request.Objective || len(got.Roles) != 3 || got.LeaderRoleID != "coordinator" {
					t.Fatalf("bad result %+v", got)
				}
				for _, role := range got.Roles {
					if role.Agent.Kind != "new_agent" || len(role.Agent.SkillIDs) != 0 || !strings.Contains(role.Agent.Instructions, request.Objective) {
						t.Fatalf("bad role %+v", role)
					}
				}
				raw, err := json.Marshal(got)
				if err != nil {
					t.Fatal(err)
				}
				if strings.Contains(string(raw), "runtime_id") || strings.Contains(string(raw), "model") || strings.Contains(string(raw), "owner_id") {
					t.Fatal("template invented resources")
				}
			})
		}
	}
}

func TestSquadConstructionTemplateRejectsInvalidInput(t *testing.T) {
	valid := squadConstructionSuggestionRequest{Name: "team", Objective: "goal", Template: "delivery"}
	for _, mutate := range []func(*squadConstructionSuggestionRequest){
		func(r *squadConstructionSuggestionRequest) { r.Name = " " }, func(r *squadConstructionSuggestionRequest) { r.Objective = "" },
		func(r *squadConstructionSuggestionRequest) { r.Name = strings.Repeat("名", 201) }, func(r *squadConstructionSuggestionRequest) { r.Template = "invented" },
		func(r *squadConstructionSuggestionRequest) { r.Constraints = make([]string, 21) },
		func(r *squadConstructionSuggestionRequest) { r.Constraints = []string{" "} },
		func(r *squadConstructionSuggestionRequest) {
			r.Constraints = make([]string, 20)
			for i := range r.Constraints {
				r.Constraints[i] = strings.Repeat("x", 4096)
			}
		},
	} {
		r := valid
		mutate(&r)
		if _, err := buildSquadConstructionSuggestion("ws-1", r); err == nil {
			t.Fatalf("accepted invalid %+v", r)
		}
	}
}
