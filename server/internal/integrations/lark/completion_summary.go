package lark

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/multica-ai/multica/server/internal/tasksummary"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// SendCompletionSummary sends a new native interactive card, never a text fallback.
func SendCompletionSummary(ctx context.Context, client APIClient, resolver CredentialsResolver, row db.ChannelInstallation, target tasksummary.Target, summary tasksummary.Summary) (string, error) {
	if client == nil || !client.IsConfigured() || resolver == nil {
		return "", errors.New("feishu: summary transport unavailable")
	}
	cardJSON, err := completionSummaryCardJSON(summary.Card)
	if err != nil {
		return "", err
	}
	inst, err := installationFromRow(row)
	if err != nil {
		return "", errors.New("feishu: summary installation invalid")
	}
	secret, err := resolver.DecryptAppSecret(inst)
	if err != nil || secret == "" || inst.AppID == "" {
		return "", errors.New("feishu: summary credentials invalid")
	}
	creds := InstallationCredentials{AppID: inst.AppID, AppSecret: secret, Region: RegionOrDefault(inst.Region)}
	if inst.TenantKey.Valid {
		creds.TenantKey = inst.TenantKey.String
	}
	id, err := client.SendInteractiveCard(ctx, SendCardParams{InstallationID: creds, ChatID: ChatID(target.ChatID), CardJSON: cardJSON})
	if err != nil {
		return "", errors.New("feishu: summary send failed")
	}
	if id == "" {
		return "", errors.New("feishu: summary acknowledgement missing")
	}
	return id, nil
}

// JSON 2.0 matches the existing Markdown transport and requires Feishu 7.20+.
func completionSummaryCardJSON(card tasksummary.Card) (string, error) {
	card, err := tasksummary.NormalizeCard(card)
	if err != nil {
		return "", err
	}
	payload, err := json.Marshal(map[string]any{
		"schema": "2.0",
		"config": map[string]any{
			"update_multi": true, "width_mode": "default",
			"summary": map[string]any{"content": card.Title},
			"style": map[string]any{"color": map[string]any{
				"cus-0": map[string]any{"light_mode": "rgba(77,120,166,1)", "dark_mode": "rgba(139,174,211,1)"},
			}},
		},
		// Native titles own typography; arbitrary title text_size is unsupported.
		"header": map[string]any{
			"template": card.Tone, "padding": "12px 16px 12px 16px",
			"title": map[string]any{"tag": "plain_text", "content": card.Title},
		},
		"body": map[string]any{
			"direction": "vertical", "padding": "12px 16px 12px 16px",
			"vertical_spacing": "4px", "horizontal_align": "left",
			"elements": completionSummaryElements(card),
		},
	})
	if err != nil {
		return "", err
	}
	// Keep room below the provider's message cap. Never omit risks to fit.
	if len(payload) > 28000 {
		return "", errors.New("feishu: summary card exceeds payload budget; reduce content without dropping required facts")
	}
	return string(payload), nil
}

func completionSummaryElements(card tasksummary.Card) []any {
	markdown := func(content, size string) map[string]any {
		return map[string]any{"tag": "markdown", "content": content, "text_size": size, "margin": "0px 0px 0px 0px"}
	}
	divider := func() map[string]any {
		return map[string]any{"tag": "hr", "margin": "0px 0px 0px 0px"}
	}
	var elements []any
	var summary []string
	for _, field := range card.Fields {
		content := completionSummaryFieldMarkdown(field)
		if field.Label == "当前状态" || field.Label == "总体结论" {
			content = "**" + tasksummary.EscapeCardMarkdown(field.Label) + "：** " + completionSummaryAccent(field.Value, card.Tone)
		}
		summary = append(summary, completionSummaryListItem(content))
	}
	if len(summary) > 0 {
		elements = append(elements, markdown(strings.Join(summary, "\n"), "normal"))
	}
	var sourceNotes []string
	module := 0
	for _, section := range card.Sections {
		if section.Title == "来源说明" {
			for _, line := range section.Lines {
				sourceNotes = append(sourceNotes, tasksummary.EscapeCardMarkdown(line))
			}
			for _, field := range section.Fields {
				sourceNotes = append(sourceNotes, completionSummaryFieldMarkdown(field))
			}
			continue
		}
		module++
		lines := []string{completionSummaryAccent(fmt.Sprintf("%02d｜%s", module, section.Title), "blue")}
		for i, line := range section.Lines {
			content := tasksummary.EscapeCardMarkdown(line)
			if section.Title == "验证与部署" || section.Title == "合并与来源" {
				content = completionSummaryVerificationMarkdown(line)
			} else if strings.HasPrefix(section.Title, "核心成果") && i == 1 {
				content = "**" + content + "**"
			} else if strings.HasPrefix(section.Title, "遗留风险") {
				if detail, ok := strings.CutPrefix(line, "已有记录（未独立核验）："); ok {
					content = completionSummaryAccent("已有记录（未独立核验）", "orange") + "：" + tasksummary.EscapeCardMarkdown(detail)
				}
			}
			lines = append(lines, completionSummaryListItem(content))
		}
		for _, field := range section.Fields {
			lines = append(lines, completionSummaryListItem(completionSummaryFieldMarkdown(field)))
		}
		// Two 4px element gaps around the divider keep modules 8px apart.
		elements = append(elements, divider(), markdown(strings.Join(lines, "\n"), "normal"))
	}
	if len(sourceNotes) > 0 {
		elements = append(elements, markdown("<font color='grey'>"+strings.Join(sourceNotes, "\n")+"</font>", "notation"))
	}
	if len(card.Actions) > 0 {
		elements = append(elements, divider(), completionSummaryActions(card.Actions))
	}
	return elements
}

func completionSummaryListItem(content string) string {
	return "- " + strings.ReplaceAll(content, "\n", "\n  ")
}

func completionSummaryActions(actions []tasksummary.CardAction) map[string]any {
	var columns []any
	for _, action := range actions {
		button := map[string]any{
			"tag": "button", "type": "default", "size": "small", "margin": "0px 0px 0px 0px",
			"text":      map[string]any{"tag": "plain_text", "content": action.Label},
			"behaviors": []any{map[string]any{"type": "open_url", "default_url": action.URL}},
		}
		columns = append(columns, map[string]any{"tag": "column", "width": "auto", "vertical_align": "top", "elements": []any{button}})
	}
	return map[string]any{"tag": "column_set", "flex_mode": "flow", "horizontal_spacing": "8px", "margin": "0px 0px 0px 0px", "columns": columns}
}

func completionSummaryFieldMarkdown(field tasksummary.CardField) string {
	value := tasksummary.EscapeCardMarkdown(field.Value)
	if field.Code {
		value = "`" + strings.ReplaceAll(field.Value, "`", "'") + "`"
	}
	return "**" + tasksummary.EscapeCardMarkdown(field.Label) + "：** " + value
}

func completionSummaryAccent(value, color string) string {
	switch color {
	case "blue":
		color = "cus-0"
	case "orange", "green", "red":
	default:
		color = "orange"
	}
	return "<font color='" + color + "'>**" + tasksummary.EscapeCardMarkdown(value) + "**</font>"
}

// Only typed verification sections supply status colors; result prose cannot assert a pass.
func completionSummaryVerificationMarkdown(line string) string {
	label, rest, ok := strings.Cut(line, "：")
	if !ok {
		return tasksummary.EscapeCardMarkdown(line)
	}
	switch label {
	case "专业审核", "QA", "部署", "验收", "合并结果":
	default:
		return tasksummary.EscapeCardMarkdown(line)
	}
	end := strings.IndexAny(rest, "；（(")
	if end < 0 {
		end = len(rest)
	}
	state := strings.TrimSpace(rest[:end])
	color := ""
	switch state {
	case "通过":
		color = "green"
	case "失败":
		color = "red"
	case "未核验", "未执行／跳过", "证据不足", "证据部分确认":
		color = "orange"
	default:
		return completionSummaryFieldMarkdown(tasksummary.CardField{Label: label, Value: rest})
	}
	return "**" + tasksummary.EscapeCardMarkdown(label) + "：** <font color='" + color + "'>" + tasksummary.EscapeCardMarkdown(state) + "</font>" + tasksummary.EscapeCardMarkdown(rest[end:])
}
