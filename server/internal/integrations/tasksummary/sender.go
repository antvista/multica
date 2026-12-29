// Package summarytransport sends opt-in completion summaries through installed channels.
package summarytransport

import (
	"context"
	"errors"
	"strings"

	"github.com/multica-ai/multica/server/internal/integrations/channel"
	"github.com/multica-ai/multica/server/internal/integrations/dingtalk"
	"github.com/multica-ai/multica/server/internal/integrations/lark"
	"github.com/multica-ai/multica/server/internal/tasksummary"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

var (
	ErrUnsupported   = errors.New("completion summary: channel transport unavailable")
	ErrInvalidTarget = errors.New("completion summary: installation or target invalid")
	ErrSendFailed    = errors.New("completion summary: provider send failed")
)

// Config contains server-owned transports and decrypters, never binding credentials.
type Config struct {
	LarkClient      lark.APIClient
	LarkCredentials lark.CredentialsResolver
	DingTalkOpen    func([]byte) ([]byte, error)
	DingTalkClient  *dingtalk.Client
	WecomSend       func(context.Context, tasksummary.Target, tasksummary.Summary) (string, error)
}

type installationQueries interface {
	GetChannelInstallation(context.Context, db.GetChannelInstallationParams) (db.ChannelInstallation, error)
}

type sender struct {
	q   installationQueries
	cfg Config
}

// NewSender does not start connections or subscribe to existing reply events.
func NewSender(q *db.Queries, cfg Config) tasksummary.Sender {
	s := &sender{cfg: cfg}
	if q != nil {
		s.q = q
	}
	return s
}

func (s *sender) Supports(channelType string) bool {
	if s.q == nil || !channel.MessagingEnabled(channel.Type(channelType)) {
		return false
	}
	switch channelType {
	case "feishu":
		return s.cfg.LarkClient != nil && s.cfg.LarkClient.IsConfigured() && s.cfg.LarkCredentials != nil
	case "dingtalk":
		return s.cfg.DingTalkOpen != nil && s.cfg.DingTalkClient != nil
	case "wecom":
		return s.cfg.WecomSend != nil
	default:
		return false
	}
}

func (s *sender) Send(ctx context.Context, target tasksummary.Target, summary tasksummary.Summary) (string, error) {
	if !s.Supports(target.ChannelType) {
		return "", ErrUnsupported
	}
	if !target.WorkspaceID.Valid || !target.AgentID.Valid || !target.InstallationID.Valid || strings.TrimSpace(target.ChatID) == "" || (target.ChatType != "p2p" && target.ChatType != "group") || strings.TrimSpace(summary.Markdown) == "" {
		return "", ErrInvalidTarget
	}
	row, err := s.q.GetChannelInstallation(ctx, db.GetChannelInstallationParams{ID: target.InstallationID, ChannelType: target.ChannelType})
	if err != nil || row.ID != target.InstallationID || row.WorkspaceID != target.WorkspaceID || row.AgentID != target.AgentID || row.ChannelType != target.ChannelType || row.Status != "active" {
		return "", ErrInvalidTarget
	}
	var id string
	switch target.ChannelType {
	case "feishu":
		id, err = lark.SendCompletionSummary(ctx, s.cfg.LarkClient, s.cfg.LarkCredentials, row, target, summary)
	case "dingtalk":
		id, err = dingtalk.SendCompletionSummary(ctx, s.cfg.DingTalkClient, row.Config, s.cfg.DingTalkOpen, target, summary)
	case "wecom":
		id, err = s.cfg.WecomSend(ctx, target, summary)
	default:
		return "", ErrUnsupported
	}
	// Provider errors can echo credentials or request URLs; expose only the safe classification.
	if err != nil {
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		return "", ErrSendFailed
	}
	return id, nil
}
