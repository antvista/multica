package dingtalk

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/multica-ai/multica/server/internal/tasksummary"
)

// SendCompletionSummary uses native ActionCard and explicit conversation metadata.
func SendCompletionSummary(ctx context.Context, client *Client, raw json.RawMessage, decrypt Decrypter, target tasksummary.Target, summary tasksummary.Summary) (string, error) {
	if client == nil || decrypt == nil {
		return "", errors.New("dingtalk: summary transport unavailable")
	}
	key, param, err := completionSummaryActionCard(summary.Card)
	if err != nil {
		return "", err
	}
	var cfg dingtalkBindingConfig
	if json.Unmarshal(target.Config, &cfg) != nil {
		return "", errors.New("dingtalk: summary binding invalid")
	}
	kind := ""
	switch target.ChatType {
	case "p2p":
		kind = convTypeP2P
	case "group":
		kind = convTypeGroup
	default:
		return "", errors.New("dingtalk: summary chat type unsupported")
	}
	if cfg.ConversationType != kind || cfg.ConversationID == "" || cfg.ConversationID != target.ChatID || (kind == convTypeP2P && cfg.StaffID == "") {
		return "", errors.New("dingtalk: summary binding mismatch")
	}
	creds, err := decodeCredentials(raw, decrypt)
	if err != nil || creds.AppSecret == "" || creds.AppKey == "" || creds.RobotCode == "" {
		return "", errors.New("dingtalk: summary credentials invalid")
	}
	s := &sender{client: client, robotCode: creds.RobotCode, appKey: creds.AppKey, appSecret: creds.AppSecret}
	path, body, err := s.request(sendTarget{ConversationType: kind, ConversationID: cfg.ConversationID, StaffID: cfg.StaffID}, param)
	if err != nil {
		return "", err
	}
	body["msgKey"] = key
	var resp struct {
		ProcessQueryKey string `json:"processQueryKey"`
	}
	for attempt := 0; attempt < 2; attempt++ {
		token, err := client.accessToken(ctx, creds.AppKey, creds.AppSecret)
		if err != nil {
			return "", errors.New("dingtalk: summary token unavailable")
		}
		err = client.postJSON(ctx, path, token, body, &resp)
		if errors.Is(err, errUnauthorized) && attempt == 0 {
			client.invalidate(creds.AppKey)
			continue
		}
		if err != nil {
			return "", errors.New("dingtalk: summary send failed")
		}
		if resp.ProcessQueryKey == "" {
			return "", errors.New("dingtalk: summary acknowledgement missing")
		}
		return resp.ProcessQueryKey, nil
	}
	return "", errors.New("dingtalk: summary authorization failed")
}

func completionSummaryActionCard(card tasksummary.Card) (string, string, error) {
	card, err := tasksummary.NormalizeCard(card)
	if err != nil {
		return "", "", err
	}
	// The documented ActionCard templates require real button URLs.
	if len(card.Actions) == 0 {
		return "", "", errors.New("dingtalk: native ActionCard requires a verified action URL")
	}
	key := "sampleActionCard"
	param := map[string]string{"title": card.Title, "text": tasksummary.CardMarkdown(card)}
	if len(card.Actions) == 1 {
		param["singleTitle"], param["singleURL"] = card.Actions[0].Label, card.Actions[0].URL
	} else {
		key = fmt.Sprintf("sampleActionCard%d", len(card.Actions))
		for i, action := range card.Actions {
			param[fmt.Sprintf("actionTitle%d", i+1)], param[fmt.Sprintf("actionURL%d", i+1)] = action.Label, action.URL
		}
	}
	payload, err := json.Marshal(param)
	if err != nil {
		return "", "", err
	}
	if len(payload) > markdownPayloadByteBudget {
		return "", "", errors.New("dingtalk: summary card exceeds payload budget; required facts were not omitted")
	}
	return key, string(payload), nil
}
