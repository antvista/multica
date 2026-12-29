package dingtalk

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/multica-ai/multica/server/internal/tasksummary"
)

// SendCompletionSummary uses explicit conversation metadata, never an ID-length heuristic.
func SendCompletionSummary(ctx context.Context, client *Client, raw json.RawMessage, decrypt Decrypter, target tasksummary.Target, summary tasksummary.Summary) (string, error) {
	if client == nil || decrypt == nil {
		return "", errors.New("dingtalk: summary transport unavailable")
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
	id, err := s.send(ctx, sendTarget{ConversationType: kind, ConversationID: cfg.ConversationID, StaffID: cfg.StaffID}, "# "+summary.Title+"\n\n"+summary.Markdown)
	if err != nil {
		return "", errors.New("dingtalk: summary send failed")
	}
	if id == "" {
		return "", errors.New("dingtalk: summary acknowledgement missing")
	}
	return id, nil
}
