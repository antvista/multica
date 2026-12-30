package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/issuestatus"
	"github.com/multica-ai/multica/server/internal/tasksummary"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

type CompletionSummaryService struct {
	queries   *db.Queries
	txStarter TxStarter
	appURL    string
	sender    tasksummary.Sender
	register  sync.Once
}

func NewCompletionSummaryService(queries *db.Queries, txStarter TxStarter, appURL string) *CompletionSummaryService {
	return &CompletionSummaryService{queries: queries, txStarter: txStarter, appURL: appURL}
}

// SetSender configures transport before Register or Run starts.
func (s *CompletionSummaryService) SetSender(sender tasksummary.Sender) { s.sender = sender }
func (s *CompletionSummaryService) Supports(channelType string) bool {
	return s != nil && s.sender != nil && s.sender.Supports(channelType)
}
func (s *CompletionSummaryService) Register(bus *events.Bus) {
	if s == nil || bus == nil {
		return
	}
	s.register.Do(func() {
		bus.Subscribe(protocol.EventIssueUpdated, func(e events.Event) {
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			if err := s.enqueue(ctx, e); err != nil {
				slog.Error("completion summary enqueue failed", "error", err)
			}
		})
	})
}

// Wire events carry JSON objects in fields that sqlc represents as []byte.
// Decode only transition fields and load the canonical issue separately.
type completionSummaryIssueTransition struct {
	ID          pgtype.UUID        `json:"id"`
	WorkspaceID pgtype.UUID        `json:"workspace_id"`
	Status      string             `json:"status"`
	Revision    int64              `json:"revision"`
	UpdatedAt   pgtype.Timestamptz `json:"updated_at"`
}

type completionSummaryTransition struct {
	Issue    completionSummaryIssueTransition `json:"issue"`
	Changed  bool                             `json:"status_changed"`
	Previous string                           `json:"prev_status"`
}

func decodeCompletionSummaryTransition(data []byte) (completionSummaryTransition, error) {
	var payload completionSummaryTransition
	err := json.Unmarshal(data, &payload)
	return payload, err
}

func (s *CompletionSummaryService) enqueue(ctx context.Context, e events.Event) error {
	b, err := json.Marshal(e.Payload)
	if err != nil {
		return err
	}
	payload, err := decodeCompletionSummaryTransition(b)
	if err != nil {
		return fmt.Errorf("decode completion summary transition: %w", err)
	}
	if !payload.Changed || payload.Previous == "" {
		return nil
	}
	transition := payload.Issue
	ws, err := util.ParseUUID(e.WorkspaceID)
	if err != nil || !transition.ID.Valid || transition.WorkspaceID != ws {
		return nil
	}
	resolver := issuestatus.NewResolver(ws)
	if !tasksummary.IsCompletionTransition(payload.Changed, resolver.Category(ctx, s.queries, payload.Previous), resolver.Category(ctx, s.queries, transition.Status)) {
		return nil
	}
	issue, err := s.queries.GetIssue(ctx, transition.ID)
	if err != nil {
		return err
	}
	if issue.WorkspaceID != ws || issue.Revision != transition.Revision || resolver.Category(ctx, s.queries, issue.Status) != issuestatus.CategoryDone {
		return nil
	}
	agentID := issue.AssigneeID
	switch issue.AssigneeType.String {
	case "agent":
	case "squad":
		squad, err := s.queries.GetSquad(ctx, issue.AssigneeID)
		if err != nil {
			return err
		}
		if squad.WorkspaceID != ws || squad.ArchivedAt.Valid {
			return nil
		}
		agentID = squad.LeaderID
	default:
		return nil
	}
	agent, err := s.queries.GetAgent(ctx, agentID)
	if err != nil {
		return err
	}
	if agent.WorkspaceID != ws || agent.ArchivedAt.Valid {
		return nil
	}
	settings, err := s.queries.ListEnabledAgentCompletionSummaries(ctx, db.ListEnabledAgentCompletionSummariesParams{WorkspaceID: ws, AgentID: agentID})
	if err != nil {
		return err
	}
	if len(settings) == 0 {
		return nil
	}
	targets, err := s.queries.ListCompletionSummaryTargets(ctx, db.ListCompletionSummaryTargetsParams{WorkspaceID: ws, AgentID: agentID})
	if err != nil {
		return err
	}
	recipients := s.enabledTargets(settings, targets, transition.UpdatedAt)
	if len(recipients) == 0 {
		return nil
	}
	summary, identifier, err := s.buildCompletionSummary(ctx, issue, agentID)
	if err != nil {
		return err
	}
	encoded, err := json.Marshal(recipients)
	if err != nil {
		return err
	}
	return s.queries.EnqueueCompletionSummary(ctx, db.EnqueueCompletionSummaryParams{WorkspaceID: ws, AgentID: agentID, IssueID: issue.ID, IssueRevision: issue.Revision, IssueIdentifier: identifier, Title: summary.Title, RenderedMarkdown: summary.Markdown, Targets: encoded})
}

type completionSummaryRecipient struct {
	TargetID       pgtype.UUID `json:"target_id"`
	InstallationID pgtype.UUID `json:"installation_id"`
}

func (s *CompletionSummaryService) enabledTargets(settings []db.AgentCompletionSummary, targets []db.ListCompletionSummaryTargetsRow, completedAt pgtype.Timestamptz) []completionSummaryRecipient {
	if !completedAt.Valid {
		return nil
	}
	byInstallation := make(map[pgtype.UUID]pgtype.UUID, len(settings))
	for _, setting := range settings {
		if setting.Enabled && setting.EnabledAt.Valid && !completedAt.Time.Before(setting.EnabledAt.Time) {
			byInstallation[setting.InstallationID] = setting.TargetID
		}
	}
	var recipients []completionSummaryRecipient
	for _, target := range targets {
		if id, ok := byInstallation[target.InstallationID]; ok && id == target.ChatSessionID && s.Supports(target.ChannelType) {
			recipients = append(recipients, completionSummaryRecipient{TargetID: id, InstallationID: target.InstallationID})
		}
	}
	return recipients
}

// Run processes durable pending work. Unknown crash outcomes require explicit retry.
func (s *CompletionSummaryService) Run(ctx context.Context) {
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	cleanup := time.NewTicker(time.Minute)
	defer cleanup.Stop()
	for {
		if ctx.Err() != nil {
			return
		}
		s.tick(ctx)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		case <-cleanup.C:
			if err := s.queries.CleanupCompletionSummaryOrphans(ctx); err != nil {
				slog.Error("completion summary cleanup failed", "error", err)
			}
		}
	}
}
func (s *CompletionSummaryService) tick(ctx context.Context) {
	if err := s.queries.FailStaleCompletionSummaryDeliveries(ctx); err != nil {
		slog.Error("completion summary recovery failed", "error", err)
		return
	}
	for n := 0; n < 20 && ctx.Err() == nil; n++ {
		d, err := s.queries.ClaimCompletionSummaryDelivery(ctx)
		if errors.Is(err, pgx.ErrNoRows) {
			return
		}
		if err != nil {
			slog.Error("completion summary claim failed", "error", err)
			return
		}
		s.deliver(ctx, d)
	}
}
func (s *CompletionSummaryService) deliver(ctx context.Context, d db.CompletionSummaryDelivery) {
	status, messageID, reason := "cancelled", "", "configuration or target is no longer active"
	settings, err := s.queries.GetAgentCompletionSummary(ctx, db.GetAgentCompletionSummaryParams{WorkspaceID: d.WorkspaceID, AgentID: d.AgentID, InstallationID: d.InstallationID})
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		s.finish(ctx, d, "failed", "", "failed to check configuration")
		return
	}
	if err == nil && settings.Enabled && settings.TargetID == d.TargetID && settings.EnabledAt.Valid && !d.CreatedAt.Time.Before(settings.EnabledAt.Time) {
		issue, err := s.queries.GetIssue(ctx, d.IssueID)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			s.finish(ctx, d, "failed", "", "failed to check issue")
			return
		}
		if err == nil && issue.WorkspaceID == d.WorkspaceID && issue.Revision == d.IssueRevision && issuestatus.NewResolver(d.WorkspaceID).Category(ctx, s.queries, issue.Status) == issuestatus.CategoryDone {
			targets, err := s.queries.ListCompletionSummaryTargets(ctx, db.ListCompletionSummaryTargetsParams{WorkspaceID: d.WorkspaceID, AgentID: d.AgentID, InstallationID: d.InstallationID})
			if err != nil {
				s.finish(ctx, d, "failed", "", "failed to check target")
				return
			}
			for _, t := range targets {
				if t.ChatSessionID != d.TargetID || t.InstallationID != d.InstallationID {
					continue
				}
				if !s.Supports(t.ChannelType) {
					status = "failed"
					reason = "summary transport unavailable"
					break
				}
				summary, _, err := s.buildCompletionSummary(ctx, issue, d.AgentID)
				if err != nil {
					status, reason = "failed", "failed to load structured summary facts"
					break
				}
				// Keep the durable audit content in sync with the card actually sent.
				if err := s.queries.UpdateCompletionSummaryContent(ctx, db.UpdateCompletionSummaryContentParams{ID: d.ID, Title: summary.Title, RenderedMarkdown: summary.Markdown}); err != nil {
					status, reason = "failed", "failed to save structured summary audit"
					break
				}
				sendCtx, cancel := context.WithTimeout(ctx, 60*time.Second)
				messageID, err = s.sender.Send(sendCtx, tasksummary.Target{WorkspaceID: d.WorkspaceID, AgentID: d.AgentID, InstallationID: t.InstallationID, ChannelType: t.ChannelType, ChatID: t.ChannelChatID, ChatType: t.ChatType, Config: t.Config}, summary)
				cancel()
				if err != nil {
					status = "failed"
					reason = "channel delivery failed; retry may duplicate a message"
				} else {
					status = "sent"
					reason = ""
				}
				break
			}
		} else {
			reason = "issue is no longer completed or completion revision was superseded"
		}
	}
	s.finish(ctx, d, status, messageID, reason)
}
func (s *CompletionSummaryService) finish(ctx context.Context, d db.CompletionSummaryDelivery, status, id, reason string) {
	// Persist an outcome even when the worker shutdown cancelled the send context.
	saveCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	if err := s.queries.FinishCompletionSummaryDelivery(saveCtx, db.FinishCompletionSummaryDeliveryParams{ID: d.ID, Status: status, LastError: pgtype.Text{String: reason, Valid: reason != ""}, UpstreamMessageID: pgtype.Text{String: id, Valid: id != ""}}); err != nil {
		slog.Error("completion summary outcome persistence failed", "error", err)
	}
}
