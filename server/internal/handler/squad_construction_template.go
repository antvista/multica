package handler

import (
	"fmt"
	"strings"
	"unicode/utf8"
)

type squadConstructionScope struct {
	Kind string `json:"kind"`
	ID   string `json:"id"`
	Name string `json:"name"`
}
type squadConstructionSuggestionRequest struct {
	Scope struct {
		Kind string `json:"kind"`
		ID   string `json:"id"`
	} `json:"scope"`
	Name         string   `json:"name"`
	Objective    string   `json:"objective"`
	Constraints  []string `json:"constraints"`
	Deliverables []string `json:"deliverables"`
	Template     string   `json:"template"`
	Locale       string   `json:"locale"`
}
type squadSuggestedAgent struct {
	Kind         string   `json:"kind"`
	Name         string   `json:"name"`
	Description  string   `json:"description"`
	Instructions string   `json:"instructions"`
	SkillIDs     []string `json:"skill_ids"`
}
type squadSuggestedRole struct {
	ID               string              `json:"id"`
	Title            string              `json:"title"`
	Responsibility   string              `json:"responsibility"`
	Reason           string              `json:"reason"`
	Deliverables     []string            `json:"deliverables"`
	Acceptance       []string            `json:"acceptance"`
	CollaboratesWith []string            `json:"collaborates_with"`
	Agent            squadSuggestedAgent `json:"agent"`
}
type squadConstructionSuggestion struct {
	SchemaVersion int                  `json:"schema_version"`
	Source        string               `json:"source"`
	WorkspaceID   string               `json:"workspace_id"`
	Name          string               `json:"name"`
	Objective     string               `json:"objective"`
	Constraints   []string             `json:"constraints"`
	Deliverables  []string             `json:"deliverables"`
	LeaderRoleID  string               `json:"leader_role_id"`
	Roles         []squadSuggestedRole `json:"roles"`
}

func canSuggestSquadConstruction(role, actorID, kind, ownerID string) bool {
	if actorID == "" || (kind != "workspace" && kind != "project" && kind != "squad") {
		return false
	}
	if role == "owner" || role == "admin" {
		return true
	}
	return (kind == "project" || kind == "squad") && actorID == ownerID
}

var squadTemplateCopy = map[string][9]string{
	"en":      {"Coordinator", "Implementer", "Reviewer", "Plan work and coordinate delivery", "Implement changes and collect evidence", "Independently verify results", "Delivery plan", "Implementation evidence", "Review record"},
	"fr":      {"Coordinateur", "Réalisateur", "Vérificateur", "Planifier et coordonner la livraison", "Réaliser les changements et collecter les preuves", "Vérifier les résultats de façon indépendante", "Plan de livraison", "Preuves de réalisation", "Compte rendu de vérification"},
	"ja":      {"調整担当", "実装担当", "レビュー担当", "作業を計画し成果物を調整する", "実装して証拠を収集する", "成果を独立して検証する", "実施計画", "実装の証拠", "レビュー記録"},
	"ko":      {"조정 담당", "구현 담당", "검토 담당", "작업을 계획하고 결과물을 조정", "변경을 구현하고 증거를 수집", "결과를 독립적으로 검증", "작업 계획", "구현 증거", "검토 기록"},
	"zh-Hans": {"协调负责人", "实施智能体", "复核智能体", "拆解需求并协调交付", "执行实施步骤并收集证据", "独立核对结果与证据", "交付计划", "实施证据", "复核记录"},
	"zh-Hant": {"協調負責人", "實施智慧體", "複核智慧體", "拆解需求並協調交付", "執行實施步驟並收集證據", "獨立核對結果與證據", "交付計畫", "實施證據", "複核記錄"},
}

func buildSquadConstructionSuggestion(workspaceID string, request squadConstructionSuggestionRequest) (squadConstructionSuggestion, error) {
	var empty squadConstructionSuggestion
	validText := func(value string, limit int) bool {
		return strings.TrimSpace(value) != "" && utf8.RuneCountInString(value) <= limit
	}
	if !validText(request.Name, 200) || !validText(request.Objective, 4096) {
		return empty, fmt.Errorf("name and objective are required and must fit the input limits")
	}
	if request.Template != "delivery" && request.Template != "data" && request.Template != "general" {
		return empty, fmt.Errorf("unknown team template")
	}
	for _, values := range [][]string{request.Constraints, request.Deliverables} {
		if len(values) > 20 {
			return empty, fmt.Errorf("at most 20 constraints or deliverables are allowed")
		}
		for _, value := range values {
			if !validText(value, 4096) {
				return empty, fmt.Errorf("constraints and deliverables must be nonempty bounded text")
			}
		}
	}
	locale := request.Locale
	if locale == "zh-CN" {
		locale = "zh-Hans"
	}
	if locale == "zh-TW" {
		locale = "zh-Hant"
	}
	copy, ok := squadTemplateCopy[locale]
	if !ok {
		copy = squadTemplateCopy["en"]
	}
	constraints := append([]string{}, request.Constraints...)
	deliverables := append([]string{}, request.Deliverables...)
	result := squadConstructionSuggestion{SchemaVersion: 1, Source: "template", WorkspaceID: workspaceID, Name: strings.TrimSpace(request.Name), Objective: strings.TrimSpace(request.Objective), Constraints: constraints, Deliverables: deliverables, LeaderRoleID: "coordinator", Roles: []squadSuggestedRole{}}
	ids := []string{"coordinator", "implementer", "reviewer"}
	for i, id := range ids {
		responsibility := copy[i+3]
		if i == 1 && request.Template == "data" {
			switch locale {
			case "zh-Hans":
				responsibility = "执行只读数据核对并记录口径与证据"
			case "zh-Hant":
				responsibility = "執行唯讀資料核對並記錄口徑與證據"
			case "fr":
				responsibility = "Vérifier les données en lecture seule et documenter les critères"
			case "ja":
				responsibility = "読み取り専用でデータと定義を検証する"
			case "ko":
				responsibility = "읽기 전용 데이터와 기준을 검증"
			default:
				responsibility = "Verify data read-only and document definitions and evidence"
			}
		}
		instructions := strings.Join(append([]string{responsibility, result.Objective}, constraints...), "\n\n")
		if utf8.RuneCountInString(instructions) > 32768 {
			return empty, fmt.Errorf("combined instructions exceed the input limit")
		}
		collaborators := []string{}
		for _, other := range ids {
			if other != id {
				collaborators = append(collaborators, other)
			}
		}
		result.Roles = append(result.Roles, squadSuggestedRole{ID: id, Title: copy[i], Responsibility: responsibility, Reason: responsibility, Deliverables: []string{copy[i+6]}, Acceptance: []string{copy[5]}, CollaboratesWith: collaborators, Agent: squadSuggestedAgent{Kind: "new_agent", Name: copy[i], Description: responsibility, Instructions: instructions, SkillIDs: []string{}}})
	}
	return result, nil
}
