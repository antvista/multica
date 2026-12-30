package service

import (
	"context"
	"fmt"
	"net/url"
	"strings"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/issuestatus"
	"github.com/multica-ai/multica/server/internal/tasksummary"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// buildCompletionSummary reads canonical, workspace-scoped facts, not claims inferred from prose.
func (s *CompletionSummaryService) buildCompletionSummary(ctx context.Context, issue db.Issue, agentID pgtype.UUID) (tasksummary.Summary, string, error) {
	workspace, err := s.queries.GetWorkspace(ctx, issue.WorkspaceID)
	if err != nil {
		return tasksummary.Summary{}, "", err
	}
	agent, err := s.queries.GetAgent(ctx, agentID)
	if err != nil {
		return tasksummary.Summary{}, "", err
	}
	if agent.WorkspaceID != issue.WorkspaceID || agent.ArchivedAt.Valid {
		return tasksummary.Summary{}, "", fmt.Errorf("summary agent is no longer active in the workspace")
	}
	contextRow, err := s.queries.GetCompletionSummaryContext(ctx, db.GetCompletionSummaryContextParams{WorkspaceID: issue.WorkspaceID, ID: issue.ID})
	if err != nil {
		return tasksummary.Summary{}, "", err
	}
	result, err := s.queries.GetCompletionSummaryResult(ctx, db.GetCompletionSummaryResultParams{IssueID: issue.ID, AgentID: agentID, WorkspaceID: issue.WorkspaceID})
	if err != nil {
		return tasksummary.Summary{}, "", err
	}
	reviews, err := s.queries.ListCompletionSummaryReviewRecords(ctx, db.ListCompletionSummaryReviewRecordsParams{WorkspaceID: issue.WorkspaceID, IssueID: issue.ID})
	if err != nil {
		return tasksummary.Summary{}, "", err
	}
	prs, err := s.queries.ListCompletionSummaryPullRequests(ctx, db.ListCompletionSummaryPullRequestsParams{WorkspaceID: issue.WorkspaceID, IssueID: issue.ID})
	if err != nil {
		return tasksummary.Summary{}, "", err
	}
	identifier := fmt.Sprintf("%s-%d", workspace.IssuePrefix, issue.Number)
	facts := tasksummary.CompletionFacts{
		Identifier: identifier, Title: issue.Title, Status: issue.Status, Assignee: agent.Name,
		Project: contextRow.ProjectName.String, UpdatedAt: issue.UpdatedAt.Time,
		ChildrenDone: int(contextRow.ChildrenDone), ChildrenTotal: int(contextRow.ChildrenTotal), Result: result,
		GoalScope: "目标见任务描述；实际范围据下列成果记录整理，二者是否完整一致未核验。",
	}
	if issuestatus.NewResolver(issue.WorkspaceID).Category(ctx, s.queries, issue.Status) == issuestatus.CategoryDone {
		facts.Status = "done"
	}
	if contextRow.ParentNumber.Valid {
		facts.ParentIdentifier = fmt.Sprintf("%s-%d", workspace.IssuePrefix, contextRow.ParentNumber.Int32)
	}
	if issue.Description.Valid && issue.Description.String != "" {
		facts.GoalScope = "任务描述摘要：" + tasksummary.SafeText(issue.Description.String, 250) + "；实际范围据成果记录整理，完整一致性未核验。"
	}
	if u, err := url.Parse(s.appURL); err == nil && tasksummary.ValidCardURL(s.appURL) {
		u.Path = strings.TrimRight(u.Path, "/") + "/" + url.PathEscape(workspace.Slug) + "/issues/" + url.PathEscape(util.UUIDToString(issue.ID))
		u.RawQuery, u.Fragment = "", ""
		facts.Actions = append(facts.Actions, tasksummary.CardAction{Label: "查看任务", URL: u.String()})
	}
	applyCompletionReviews(&facts, issue.Revision, reviews)
	applyCompletionPullRequests(&facts, prs)
	card, err := tasksummary.NormalizeCard(tasksummary.BuildCompletionCard(facts))
	if err != nil {
		return tasksummary.Summary{}, "", err
	}
	markdown := tasksummary.CardMarkdown(card)
	for _, action := range card.Actions {
		markdown += "\n" + action.Label + "：" + action.URL
	}
	return tasksummary.Summary{Title: card.Title, Markdown: markdown, Card: card}, identifier, nil
}

func applyCompletionReviews(f *tasksummary.CompletionFacts, revision int64, rows []db.ListCompletionSummaryReviewRecordsRow) {
	seen := map[string]bool{}
	for _, r := range rows {
		category := r.Kind
		switch r.Kind {
		case "qa", "test", "test_report":
			category = "qa"
		case "deployment", "deploy":
			category = "deployment"
		case "review", "code_review", "pull_request":
			category = "review"
		default:
		}
		if seen[category] {
			continue
		}
		seen[category] = true // Newest decision for the same process wins, including aliases.
		v := tasksummary.Verification{State: r.Conclusion, Source: "平台审核记录", Detail: r.Reason}
		if r.EvidenceRevision != revision || r.ReviewRevision != revision || r.Version != r.ReviewVersion {
			v.State = "unknown"
			v.Detail = "历史或版本不匹配记录，不作为本轮通过证据；" + r.Reason
		}
		f.Sources = append(f.Sources, fmt.Sprintf("审核证据：%s／%s；版本 %s；证据修订 %d，审核修订 %d", r.Kind, r.Source, r.Version, r.EvidenceRevision, r.ReviewRevision))
		f.Risks = append(f.Risks, tasksummary.ResultBoundaries(r.Reason)...)
		if r.Conclusion == "partially_confirmed" || r.Conclusion == "evidence_insufficient" {
			f.Risks = append(f.Risks, "审核记录存在部分确认或证据不足："+r.Reason)
		}
		switch r.Kind {
		case "qa", "test", "test_report":
			f.QA = v
		case "deployment", "deploy":
			f.Deployment = v
		case "acceptance":
			f.Acceptance = v
		case "review", "code_review", "pull_request":
			f.Review = v
		default:
			f.Sources = append(f.Sources, "该证据类型未定义流程通过语义，未据此认定审核或验收通过。")
		}
		// Only current same-origin report references become report actions.
		if v.State != "unknown" && tasksummary.ValidCardURL(r.Reference) {
			ref, _ := url.Parse(r.Reference)
			for _, action := range f.Actions {
				base, _ := url.Parse(action.URL)
				if action.Label == "查看任务" && base.Scheme == ref.Scheme && base.Host == ref.Host {
					f.Actions = append(f.Actions, tasksummary.CardAction{Label: "查看报告", URL: r.Reference})
					break
				}
			}
		}
		// Evidence versions describe reviewed artifacts, not deployed release versions.
	}
	if len(rows) == 20 {
		f.Risks = append(f.Risks, "仅汇总最近 20 条审核记录；更早记录未覆盖，请在任务中核对。")
	}
}

func applyCompletionPullRequests(f *tasksummary.CompletionFacts, rows []db.ListCompletionSummaryPullRequestsRow) {
	if len(rows) == 0 {
		return
	}
	merged := 0
	for _, pr := range rows {
		label := "PR"
		if pr.Provider == "gitlab" {
			label = "MR"
		}
		state := "平台状态：" + pr.State
		if pr.State == "merged" && pr.MergedAt.Valid {
			merged++
			state = "已合并；合并时间 " + pr.MergedAt.Time.UTC().Format("2006-01-02 15:04:05") + "（UTC）"
		}
		recorded := "未知／未核验"
		if pr.RecordedAt.Valid {
			recorded = pr.RecordedAt.Time.UTC().Format("2006-01-02 15:04:05") + "（UTC）"
		}
		f.Sources = append(f.Sources, fmt.Sprintf("%s %s #%d：%s；记录时间 %s", pr.Provider, label, pr.PrNumber, state, recorded))
		if tasksummary.ValidCardURL(pr.HtmlUrl) {
			f.Actions = append(f.Actions, tasksummary.CardAction{Label: fmt.Sprintf("查看 %s #%d", label, pr.PrNumber), URL: pr.HtmlUrl})
		}
		if f.SHA == "" {
			f.SHA, f.Branch = pr.HeadSha, pr.BaseRef.String
		}
	}
	f.Merge = tasksummary.Verification{Source: "平台 PR/MR 历史记录；本轮未刷新远端", Detail: fmt.Sprintf("%d／%d 关联 PR/MR 有合并记录；不等于部署或整体验收通过。", merged, len(rows))}
	if merged == len(rows) && len(rows) < 20 {
		f.Merge.State = "passed"
	}
	if len(rows) == 20 {
		f.Risks = append(f.Risks, "关联 PR/MR 只汇总最近 20 条，合并范围未完全覆盖。")
	}
}
