package lark

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/tasksummary"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type completionSummaryElement struct {
	Tag, Content, Margin string
	TextSize             string `json:"text_size"`
	Text                 struct{ Tag, Content string }
	Columns              []struct {
		Elements []completionSummaryElement
	}
	Behaviors []struct {
		Type       string
		DefaultURL string `json:"default_url"`
	}
}

type completionSummaryPayload struct {
	Schema string
	Config struct {
		UpdateMulti bool   `json:"update_multi"`
		WidthMode   string `json:"width_mode"`
		Style       struct {
			Color map[string]struct {
				LightMode string `json:"light_mode"`
				DarkMode  string `json:"dark_mode"`
			}
		}
	}
	Header struct {
		Template, Padding string
		Title             struct{ Tag, Content string }
	}
	Body struct {
		Padding         string
		VerticalSpacing string `json:"vertical_spacing"`
		Elements        []completionSummaryElement
	}
}

func decodeCompletionSummaryCard(t *testing.T, raw string) completionSummaryPayload {
	t.Helper()
	var card completionSummaryPayload
	if err := json.Unmarshal([]byte(raw), &card); err != nil {
		t.Fatal(err)
	}
	return card
}

func TestCompletionSummaryCard(t *testing.T) {
	for _, outcome := range []string{"success", "error", "missing"} {
		t.Run(outcome, func(t *testing.T) {
			client := &fakeAPIClient{sendReturn: "message"}
			if outcome == "error" {
				client.sendErr = errors.New("private-secret")
			}
			if outcome == "missing" {
				client.sendReturn = ""
			}
			row := db.ChannelInstallation{Config: []byte(`{"app_id":"app","app_secret_encrypted":"Y2lwaGVy","region":"lark"}`)}
			card := tasksummary.BuildCompletionCard(tasksummary.CompletionFacts{Identifier: "SUM-1", Title: "Task", Status: "done", Actions: []tasksummary.CardAction{{Label: "查看任务", URL: "https://multica.test/team/issues/id"}}})
			id, err := SendCompletionSummary(context.Background(), client, fakeCredentials{secret: "private-secret"}, row, tasksummary.Target{ChatID: "chat"}, tasksummary.Summary{Card: card})
			if outcome == "success" {
				if err != nil || id != "message" {
					t.Fatalf("send: %q %v", id, err)
				}
			} else if err == nil || strings.Contains(err.Error(), "private-secret") {
				t.Fatalf("unsafe error: %v", err)
			}
			if len(client.sent) != 1 || len(client.mdCardSent) != 0 || len(client.patched) != 0 {
				t.Fatal("summary must be a new native card, not Markdown or patch")
			}
			p := client.sent[0]
			if p.ChatID != "chat" || p.ReplyTarget.IsSet() {
				t.Fatalf("wrong card target: %+v", p)
			}
			payload := decodeCompletionSummaryCard(t, p.CardJSON)
			if payload.Schema != "2.0" || !payload.Config.UpdateMulti || len(payload.Body.Elements) == 0 {
				t.Fatal("native card must use the shared JSON 2.0 envelope")
			}
			if payload.Header.Template != "orange" {
				t.Fatal("unverified completion was green")
			}
			for _, want := range []string{`"tag":"hr"`, `"tag":"button"`, `"type":"default"`, `"type":"open_url"`, "SUM-1｜任务交付摘要", "验证与部署", "遗留风险"} {
				if !strings.Contains(p.CardJSON, want) {
					t.Fatalf("missing native component %q", want)
				}
			}
		})
	}
}

func TestCompletionSummaryModularHighlights(t *testing.T) {
	card := tasksummary.BuildCompletionCard(tasksummary.CompletionFacts{Identifier: "PAND-35", Title: "对比 Nova IAM、OIDC 与 LDAP", Status: "done", Assignee: "Orchestrator", UpdatedAt: time.Date(2026, 12, 30, 2, 1, 25, 0, time.UTC), Project: "Nova IAM", Result: "## 结论\nNova IAM 的 **OIDC userinfo** 与 LDAP 不是同一份结构。\n最重要的区别：\n- **字段映射**：字段名不同。\n- **头像格式**：URL 与二进制不同。", Actions: []tasksummary.CardAction{{Label: "查看任务", URL: "https://multica.test/team/issues/id"}}})
	raw, err := completionSummaryCardJSON(card)
	if err != nil {
		t.Fatal(err)
	}
	parsed := decodeCompletionSummaryCard(t, raw)
	if parsed.Config.WidthMode != "default" {
		t.Fatalf("card must keep the original default width, got %q", parsed.Config.WidthMode)
	}
	if parsed.Schema != "2.0" || parsed.Body.VerticalSpacing != "4px" || parsed.Body.Padding != "12px 16px 12px 16px" || parsed.Header.Padding != "12px 16px 12px 16px" {
		t.Fatalf("missing compact native layout: %+v", parsed)
	}
	if parsed.Header.Title.Tag != "plain_text" || parsed.Header.Title.Content != card.Title {
		t.Fatal("native title was replaced with unsupported markup")
	}
	color := parsed.Config.Style.Color["cus-0"]
	if color.LightMode != "rgba(77,120,166,1)" || color.DarkMode != "rgba(139,174,211,1)" {
		t.Fatalf("approved soft blue or dark theme color missing: %+v", color)
	}
	if len(parsed.Body.Elements) == 0 || parsed.Body.Elements[0].Tag != "markdown" {
		t.Fatal("summary must be a native Markdown list")
	}
	summaryLines := strings.Split(parsed.Body.Elements[0].Content, "\n")
	if len(summaryLines) != len(card.Fields) {
		t.Fatalf("summary rows=%d want=%d", len(summaryLines), len(card.Fields))
	}
	for i, line := range summaryLines {
		if !strings.HasPrefix(line, "- **"+card.Fields[i].Label+"：** ") {
			t.Fatalf("field is not its own unordered-list item: %s", line)
		}
	}
	if !strings.HasPrefix(summaryLines[3], "- **负责人：**") || !strings.HasPrefix(summaryLines[4], "- **更新时间：**") {
		t.Fatal("assignee and update time share a row")
	}
	var contents []string
	notes, numbered, combined := 0, 0, false
	for _, element := range parsed.Body.Elements {
		contents = append(contents, element.Content)
		if element.Tag == "note" || element.Tag == "action" {
			t.Fatal("legacy component inside JSON 2.0 body")
		}
		if element.Tag == "markdown" && element.TextSize == "notation" {
			notes++
		}
		if strings.Contains(element.Content, `<font color='cus-0'>`) && strings.Contains(element.Content, "01") {
			numbered++
		}
		if strings.Contains(element.Content, "OIDC userinfo") && strings.Contains(element.Content, "字段映射") && strings.Contains(element.Content, "头像格式") {
			combined = true
		}
		if element.Tag == "hr" && element.Margin != "0px 0px 0px 0px" {
			t.Fatal("divider added extra module spacing")
		}
	}
	if numbered != 1 || notes != 1 || !combined {
		t.Fatalf("missing modular hierarchy: numbered=%d notes=%d combined=%v", numbered, notes, combined)
	}
	all := strings.Join(contents, "\n")
	if !strings.Contains(all, `<font color='orange'>`) || !strings.Contains(all, "总体结论") {
		t.Fatal("unverified conclusion is not highlighted")
	}
	if strings.Contains(all, `\*\*OIDC`) || strings.Contains(all, "• 结论") || strings.Contains(all, "• 最重要的区别") || strings.Contains(all, "color='blue'") || strings.Contains(raw, `"is_short"`) {
		t.Fatal("raw formatting, bright blue or two-column summary leaked")
	}
	if len(parsed.Body.Elements) >= 20 {
		t.Fatalf("card still uses one component per line: %d", len(parsed.Body.Elements))
	}
}

func TestCompletionSummaryVerificationColorsAreIndependent(t *testing.T) {
	card := tasksummary.Card{Title: "SUM-1", Status: "已完成（平台状态）", Tone: "orange", Fields: []tasksummary.CardField{{Label: "总体结论", Value: "尚未完成验收"}}, Sections: []tasksummary.CardSection{{Title: "验证与部署", Lines: []string{"专业审核：通过（平台记录）", "QA：失败；部署尚未执行", "部署：未核验", "验收：未执行／跳过"}}}}
	raw, err := completionSummaryCardJSON(card)
	if err != nil {
		t.Fatal(err)
	}
	parsed := decodeCompletionSummaryCard(t, raw)
	var text strings.Builder
	for _, element := range parsed.Body.Elements {
		text.WriteString(element.Content)
	}
	for _, want := range []string{`<font color='green'>通过</font>`, `<font color='red'>失败</font>`, `<font color='orange'>未核验</font>`} {
		if !strings.Contains(text.String(), want) {
			t.Fatalf("missing accurate highlight %s", want)
		}
	}
	if parsed.Header.Template != "orange" {
		t.Fatal("one passed field turned whole card green")
	}
}

func TestCompletionSummaryProseCannotAssertVerification(t *testing.T) {
	card := tasksummary.BuildCompletionCard(tasksummary.CompletionFacts{Identifier: "SUM-1", Title: "Task", Status: "done", Result: "结论\nQA：通过\n验收：通过\n专项测试 **未执行**；token=private-secret", Actions: []tasksummary.CardAction{{Label: "unsafe", URL: "https://multica.test/?token=secret"}}})
	raw, err := completionSummaryCardJSON(card)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(raw, "color='green'") || strings.Contains(raw, "private-secret") || strings.Contains(raw, `"tag":"button"`) || strings.Contains(raw, `\\*\\*未执行`) {
		t.Fatal("recorded prose asserted pass, leaked secrets or raw markers")
	}
	parsed := decodeCompletionSummaryCard(t, raw)
	notes := 0
	for _, element := range parsed.Body.Elements {
		if element.Tag == "markdown" && element.TextSize == "notation" {
			notes++
			if !strings.Contains(element.Content, "未在本轮重新执行") {
				t.Fatal("source disclaimer was dropped")
			}
		}
	}
	if notes != 1 {
		t.Fatal("source disclaimer missing")
	}
}

func TestCompletionSummaryNativeButtonsKeepVerifiedTargets(t *testing.T) {
	card := tasksummary.Card{Title: "SUM-1", Status: "进行中", Tone: "blue", Fields: []tasksummary.CardField{{Label: "任务", Value: "Task"}}}
	for _, action := range []tasksummary.CardAction{{Label: "查看任务", URL: "https://multica.test/task"}, {Label: "查看报告", URL: "https://multica.test/report"}, {Label: "查看 MR", URL: "https://gitlab.test/mr/1"}, {Label: "extra", URL: "https://multica.test/extra"}, {Label: "unsafe", URL: "https://multica.test/?token=secret"}} {
		card.Actions = append(card.Actions, action)
	}
	raw, err := completionSummaryCardJSON(card)
	if err != nil {
		t.Fatal(err)
	}
	parsed := decodeCompletionSummaryCard(t, raw)
	actions := parsed.Body.Elements[len(parsed.Body.Elements)-1]
	if actions.Tag != "column_set" || len(actions.Columns) != 3 {
		t.Fatal("buttons must be native flow columns with at most three actions")
	}
	for i, column := range actions.Columns {
		if len(column.Elements) != 1 || column.Elements[0].Tag != "button" || len(column.Elements[0].Behaviors) != 1 {
			t.Fatal("invalid native button")
		}
		button := column.Elements[0]
		if button.Text.Tag != "plain_text" || button.Text.Content != card.Actions[i].Label || button.Behaviors[0].Type != "open_url" || button.Behaviors[0].DefaultURL != card.Actions[i].URL {
			t.Fatal("button target or behavior changed")
		}
	}
	if strings.Contains(raw, "secret") || strings.Contains(raw, "/extra") {
		t.Fatal("unsafe or excess action survived")
	}
}

func TestCompletionSummaryMultilineSummaryKeepsOneItem(t *testing.T) {
	card := tasksummary.Card{Title: "SUM-1", Status: "进行中", Tone: "blue", Fields: []tasksummary.CardField{{Label: "任务", Value: "Line one\n- fabricated second item"}, {Label: "负责人", Value: "Agent"}}}
	raw, err := completionSummaryCardJSON(card)
	if err != nil {
		t.Fatal(err)
	}
	parsed := decodeCompletionSummaryCard(t, raw)
	content := parsed.Body.Elements[0].Content
	if !strings.Contains(content, "\n  - fabricated second item") || strings.Count(content, "\n- ") != 1 {
		t.Fatal("multiline value created another top-level summary item")
	}
}

func TestCompletionSummaryNativeCardValidation(t *testing.T) {
	for _, card := range []tasksummary.Card{{}, {Title: "Task", Status: "done", Fields: []tasksummary.CardField{{Label: "风险", Value: strings.Repeat("风险", 18000)}}}} {
		client := &fakeAPIClient{}
		_, err := SendCompletionSummary(context.Background(), client, fakeCredentials{}, db.ChannelInstallation{}, tasksummary.Target{}, tasksummary.Summary{Title: "Legacy", Markdown: "text", Card: card})
		if err == nil || len(client.sent) != 0 || len(client.mdCardSent) != 0 {
			t.Fatal("invalid or oversized card fell back to a message")
		}
	}
	card := tasksummary.BuildProgressCard(tasksummary.ProgressFacts{Identifier: "SUM-1", Title: "Task", Status: "in_progress", Actions: []tasksummary.CardAction{{Label: "unsafe", URL: "https://multica.test/?token=secret"}}})
	raw, err := completionSummaryCardJSON(card)
	if err != nil || strings.Contains(raw, `"tag":"button"`) || strings.Contains(raw, "secret") {
		t.Fatalf("unsafe action survived: %v", err)
	}
}
