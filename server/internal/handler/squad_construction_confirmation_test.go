package handler

import (
	"encoding/json"
	"strings"
	"testing"
)

const constructionTestWorkspace = "01900000-0000-7000-8000-000000000001"
const constructionTestAgent = "01900000-0000-7000-8000-000000000002"

func constructionRequestFixture() constructionConfirmationRequest {
	var req constructionConfirmationRequest
	_ = json.Unmarshal([]byte(`{"client_request_id":"request-1","scope":{"kind":"workspace","id":"`+constructionTestWorkspace+`"},"suggestion":{"schema_version":1,"source":"manual","workspace_id":"`+constructionTestWorkspace+`","name":"Delivery","objective":"Ship safely","constraints":[],"deliverables":[],"leader_role_id":"lead","roles":[{"id":"lead","title":"Lead","responsibility":"Coordinate","reason":"Needed","deliverables":["Result"],"acceptance":["Verified"],"collaborates_with":[],"agent":{"kind":"existing_agent","agent_id":"`+constructionTestAgent+`"}}]}}`), &req)
	return req
}

func TestConstructionAgentChoiceRejectsUnknownAndCrossKindFields(t *testing.T) {
	for _, payload := range []string{
		`{"kind":"existing_agent","agent_id":"` + constructionTestAgent + `","name":""}`,
		`{"kind":"member","member_id":"` + constructionTestAgent + `","runtime_id":""}`,
		`{"kind":"new_agent","name":"New","owner_id":"` + constructionTestAgent + `"}`,
		`{"kind":"new_agent","permission_mode":"public_to"}`,
		`{"kind":"existing_agent","agent_id":"` + constructionTestAgent + `","skill_ids":[]}`,
	} {
		var choice constructionAgentChoice
		if err := json.Unmarshal([]byte(payload), &choice); err == nil {
			t.Fatalf("unexpected union fields accepted: %s", payload)
		}
	}
}

func TestConstructionConfirmationAcceptsExplicitNewAgentAndAllSources(t *testing.T) {
	for _, source := range []string{"template", "manual", "model"} {
		t.Run(source, func(t *testing.T) {
			r := constructionRequestFixture()
			r.Suggestion.Source = source
			r.Suggestion.Roles[0].Agent = constructionAgentChoice{Kind: "new_agent", Name: "Leader", Description: "Coordinate", Instructions: "User-edited work", RuntimeID: constructionTestAgent, Model: "user-model", SkillIDs: []string{}}
			got, _, err := normalizeConstructionConfirmation(r, constructionTestWorkspace)
			if err != nil || got.Suggestion.Roles[0].Agent.Instructions != "User-edited work" {
				t.Fatalf("explicit edited plan was not accepted: %v", err)
			}
		})
	}
}

func TestConstructionConfirmationNormalizesDigest(t *testing.T) {
	a := constructionRequestFixture()
	_, digestA, err := normalizeConstructionConfirmation(a, constructionTestWorkspace)
	if err != nil {
		t.Fatal(err)
	}
	a.Suggestion.Name = " Delivery "
	a.Suggestion.Constraints = nil
	_, digestB, err := normalizeConstructionConfirmation(a, constructionTestWorkspace)
	if err != nil || digestA != digestB {
		t.Fatalf("equivalent payload digest differs: %s %s %v", digestA, digestB, err)
	}
	a.Suggestion.Objective = "Changed"
	_, changed, err := normalizeConstructionConfirmation(a, constructionTestWorkspace)
	if err != nil || changed == digestA {
		t.Fatalf("edited content must conflict: %v", err)
	}
}

func TestConstructionConfirmationRejectsInvalidPlan(t *testing.T) {
	cases := map[string]func(*constructionConfirmationRequest){
		"workspace": func(r *constructionConfirmationRequest) { r.Suggestion.WorkspaceID = constructionTestAgent },
		"scope":     func(r *constructionConfirmationRequest) { r.Scope.Kind = "owner" },
		"source":    func(r *constructionConfirmationRequest) { r.Suggestion.Source = "trusted-admin" },
		"duplicate role": func(r *constructionConfirmationRequest) {
			r.Suggestion.Roles = append(r.Suggestion.Roles, r.Suggestion.Roles[0])
		},
		"duplicate member": func(r *constructionConfirmationRequest) {
			role := r.Suggestion.Roles[0]
			role.ID = "worker"
			r.Suggestion.Roles = append(r.Suggestion.Roles, role)
		},
		"leader": func(r *constructionConfirmationRequest) { r.Suggestion.LeaderRoleID = "missing" },
		"human leader": func(r *constructionConfirmationRequest) {
			r.Suggestion.Roles[0].Agent = constructionAgentChoice{Kind: "member", MemberID: constructionTestAgent}
		},
		"runtime required": func(r *constructionConfirmationRequest) {
			r.Suggestion.Roles[0].Agent = constructionAgentChoice{Kind: "new_agent", Name: "New", Description: "Description", Instructions: "Work", SkillIDs: []string{}}
		},
		"union smuggling": func(r *constructionConfirmationRequest) {
			r.Suggestion.Roles[0].Agent.RuntimeID = constructionTestAgent
		},
		"collaborator":     func(r *constructionConfirmationRequest) { r.Suggestion.Roles[0].CollaboratesWith = []string{"missing"} },
		"name limit":       func(r *constructionConfirmationRequest) { r.Suggestion.Name = strings.Repeat("界", 201) },
		"empty acceptance": func(r *constructionConfirmationRequest) { r.Suggestion.Roles[0].Acceptance = nil },
	}
	for name, mutate := range cases {
		t.Run(name, func(t *testing.T) {
			r := constructionRequestFixture()
			mutate(&r)
			if _, _, err := normalizeConstructionConfirmation(r, constructionTestWorkspace); err == nil {
				t.Fatal("invalid plan accepted")
			}
		})
	}
}
