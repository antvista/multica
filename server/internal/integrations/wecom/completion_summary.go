package wecom

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"github.com/multica-ai/multica/server/internal/tasksummary"
)

// NewCompletionSummarySender sends native template cards over the local socket and waits for real ACKs.
// The task-reply cross-replica relay is not an arbitrary-push transport.
func NewCompletionSummarySender(senders *SendersRegistry) func(context.Context, tasksummary.Target, tasksummary.Summary) (string, error) {
	if senders == nil {
		return nil
	}
	return func(ctx context.Context, target tasksummary.Target, summary tasksummary.Summary) (string, error) {
		chatType := 0
		switch target.ChatType {
		case "p2p":
			chatType = 1
		case "group":
			chatType = 2
		default:
			return "", errors.New("wecom: summary chat type unsupported")
		}
		if target.ChatID == "" {
			return "", errors.New("wecom: summary chat missing")
		}
		body, err := completionSummaryTemplateCard(target.ChatID, chatType, summary.Card)
		if err != nil {
			return "", err
		}
		sender := senders.get(target.InstallationID)
		if sender == nil {
			return "", errNoLiveConnection
		}
		release, err := sender.chats.acquire(ctx, target.ChatID)
		if err != nil {
			return "", err
		}
		defer release()
		if err := sender.sendMsgFrame(ctx, target.ChatID, body); err != nil {
			return "", err
		}
		// The aibot ACK does not supply a provider message ID.
		return "", nil
	}
}

func completionSummaryTemplateCard(chatID string, chatType int, card tasksummary.Card) (map[string]any, error) {
	card, err := tasksummary.NormalizeCard(card)
	if err != nil {
		return nil, err
	}
	// text_notice requires card_action type 1 or 2; a made-up/no-op URL is not valid.
	if len(card.Actions) == 0 {
		return nil, errors.New("wecom: native template card requires a verified action URL")
	}
	if len(card.Sections) > 6 {
		return nil, errors.New("wecom: summary has too many sections; split the report explicitly")
	}
	color := 0 // No native blue/orange source color: accurate status text remains authoritative.
	if card.Tone == "red" {
		color = 2
	} else if card.Tone == "green" {
		color = 3
	}
	var summaryLines []string
	var fields []any
	for _, f := range card.Fields {
		summaryLines = append(summaryLines, f.Label+"："+f.Value)
		// Horizontal fields are short statistics, not long report paragraphs.
		if len([]rune(f.Label)) <= 5 && len([]rune(f.Value)) <= 26 && len(fields) < 6 {
			fields = append(fields, map[string]any{"keyname": f.Label, "value": f.Value})
		}
	}
	for _, section := range card.Sections {
		summaryLines = append(summaryLines, "", section.Title)
		for _, line := range section.Lines {
			summaryLines = append(summaryLines, "• "+line)
		}
		for _, f := range section.Fields {
			summaryLines = append(summaryLines, "• "+f.Label+"："+f.Value)
		}
	}
	var jumps []any
	for _, action := range card.Actions {
		jumps = append(jumps, map[string]any{"type": 1, "title": action.Label, "url": action.URL})
	}
	template := map[string]any{
		"card_type":               "text_notice",
		"source":                  map[string]any{"desc": card.Status, "desc_color": color},
		"main_title":              map[string]any{"title": card.Title, "desc": card.Status},
		"quote_area":              map[string]any{"type": 0, "title": copyFor(LocaleZhHans).SummaryQuoteTitle, "quote_text": strings.Join(summaryLines, "\n")},
		"horizontal_content_list": fields, "jump_list": jumps,
		"card_action": map[string]any{"type": 1, "url": card.Actions[0].URL},
	}
	body := map[string]any{"chatid": chatID, "chat_type": chatType, "msgtype": "template_card", "template_card": template}
	payload, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	if len(payload) > 20000 {
		return nil, errors.New("wecom: summary card exceeds payload budget; required facts were not omitted")
	}
	return body, nil
}
