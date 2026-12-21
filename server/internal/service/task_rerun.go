package service

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/attribution"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/dbid"
)

type preparedRerunTask struct {
	params db.CreateAgentTaskParams
	attr   attribution.Result
}

func (s *TaskService) prepareRerunTask(ctx context.Context, issue db.Issue, agent db.Agent, triggerCommentID pgtype.UUID, coalescedCommentIDs []pgtype.UUID, isLeader bool, squadID pgtype.UUID, actorUserID pgtype.UUID, sourceTaskID pgtype.UUID, origin RunOrigin, fresh bool) (preparedRerunTask, error) {
	if err := guardIssueNotInTriage(ctx, s.Queries, issue.ID, origin); err != nil {
		return preparedRerunTask{}, err
	}
	if agent.ArchivedAt.Valid {
		return preparedRerunTask{}, fmt.Errorf("agent is archived")
	}
	if !agent.RuntimeID.Valid {
		return preparedRerunTask{}, ErrRerunAgentNoRuntime
	}
	source := attribution.SourceDelegation
	if issue.AssigneeType.String == "agent" && issue.AssigneeID == agent.ID {
		source = attribution.SourceCommentSource
	}
	attr := s.attributionForIssueTask(ctx, issue, triggerCommentID, source, actorUserID)
	attr, err := s.applyAttributionFallback(ctx, attr, agent)
	if err != nil {
		return preparedRerunTask{}, err
	}
	overlay := s.buildRuntimeMCPOverlay(ctx, attr.UserID, agent)
	attrSource, delegatedFrom, evidenceKind, evidenceRef := attributionCreateParams(attr)
	return preparedRerunTask{
		attr: attr,
		params: db.CreateAgentTaskParams{
			ID:                   dbid.NewV7(),
			AgentID:              agent.ID,
			RuntimeID:            agent.RuntimeID,
			IssueID:              issue.ID,
			Priority:             priorityToInt(issue.Priority),
			TriggerCommentID:     triggerCommentID,
			CoalescedCommentIds:  coalescedCommentIDs,
			TriggerSummary:       s.buildCommentTriggerSummary(ctx, issue.WorkspaceID, triggerCommentID),
			IsLeaderTask:         pgtype.Bool{Bool: isLeader, Valid: isLeader},
			SquadID:              squadID,
			ForceFreshSession:    pgtype.Bool{Bool: true, Valid: true},
			OriginatorUserID:     attr.UserID,
			AccountableUserID:    attr.AccountableUserID,
			RuleVersionID:        attr.RuleVersionID,
			RerunOfTaskID:        sourceTaskID,
			FreshRerun:           pgtype.Bool{Bool: fresh, Valid: true},
			RuntimeMcpOverlay:    overlay.Overlay,
			RuntimeConnectedApps: overlay.ConnectedApps,
			OriginatorSource:     attrSource,
			DelegatedFromTaskID:  delegatedFrom,
			TriggerEvidenceKind:  evidenceKind,
			TriggerEvidenceRefID: evidenceRef,
			HeadSha:              headShaText(s.ResolveIssueReviewSHA(ctx, issue.ID)),
		},
	}, nil
}
