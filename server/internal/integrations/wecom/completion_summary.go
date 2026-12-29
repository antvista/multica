package wecom

import (
	"context"
	"errors"

	"github.com/multica-ai/multica/server/internal/tasksummary"
)

// NewCompletionSummarySender reuses an existing local socket and its real ACK path.
// Cross-replica relay is deliberately not advertised: the existing relay routes task replies, not arbitrary pushes.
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
		if err := senders.sendTextCtx(ctx, target.InstallationID, target.ChatID, chatType, summary.Title+"\n\n"+summary.Markdown); err != nil {
			return "", err
		}
		// The aibot ACK does not provide a provider message ID.
		return "", nil
	}
}
