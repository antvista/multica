package handler

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/integrations/vcs"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type GitLabMergeAuthorizationResponse struct {
	AgentID            string `json:"agent_id"`
	SHA                string `json:"sha"`
	ExpiresAt          string `json:"expires_at"`
	Squash             bool   `json:"squash"`
	RemoveSourceBranch bool   `json:"remove_source_branch"`
}

type GitLabMergeRequestResponse struct {
	PullRequestID               string                            `json:"pull_request_id"`
	ConnectionID                string                            `json:"connection_id"`
	ProjectPath                 string                            `json:"project_path"`
	Number                      int32                             `json:"number"`
	Title                       string                            `json:"title"`
	URL                         string                            `json:"url"`
	State                       string                            `json:"state"`
	SourceBranch                string                            `json:"source_branch"`
	TargetBranch                string                            `json:"target_branch"`
	SHA                         string                            `json:"sha"`
	DetailedMergeStatus         string                            `json:"detailed_merge_status"`
	HasConflicts                bool                              `json:"has_conflicts"`
	Draft                       bool                              `json:"draft"`
	BlockingDiscussionsResolved bool                              `json:"blocking_discussions_resolved"`
	PipelineStatus              *string                           `json:"pipeline_status"`
	MergeCommitSHA              *string                           `json:"merge_commit_sha"`
	CanMerge                    bool                              `json:"can_merge"`
	CanAuthorize                bool                              `json:"can_authorize"`
	Authorization               *GitLabMergeAuthorizationResponse `json:"authorization"`
	AuthorizationSource         *string                           `json:"authorization_source"`
}

type gitLabMergeRequestInput struct {
	SHA                string `json:"sha"`
	AgentID            string `json:"agent_id"`
	Squash             bool   `json:"squash"`
	RemoveSourceBranch bool   `json:"remove_source_branch"`
}

// parseGitLabMergeRequestURL never derives a credential destination from user input.
func parseGitLabMergeRequestURL(instanceURL, raw string) (string, int32, bool) {
	base, err := url.Parse(instanceURL)
	if err != nil {
		return "", 0, false
	}
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.User != nil || u.RawQuery != "" || u.Fragment != "" || u.RawPath != "" ||
		!strings.EqualFold(u.Scheme, base.Scheme) || !strings.EqualFold(u.Host, base.Host) {
		return "", 0, false
	}
	prefix := strings.TrimRight(base.Path, "/") + "/"
	if !strings.HasPrefix(u.Path, prefix) {
		return "", 0, false
	}
	relative := strings.TrimSuffix(strings.TrimPrefix(u.Path, prefix), "/")
	parts := strings.Split(relative, "/-/merge_requests/")
	if len(parts) != 2 {
		return "", 0, false
	}
	project := strings.Split(parts[0], "/")
	if len(project) < 2 {
		return "", 0, false
	}
	for _, part := range project {
		if part == "" || part == "." || part == ".." {
			return "", 0, false
		}
	}
	n, err := strconv.ParseInt(parts[1], 10, 32)
	if err != nil || n <= 0 {
		return "", 0, false
	}
	return parts[0], int32(n), true
}

func gitLabState(state string) string {
	if state == "opened" {
		return "open"
	}
	return state
}

func gitLabMirrorState(mr vcs.GitLabMergeRequest) string {
	state := gitLabState(mr.State)
	if state == "locked" {
		state = "open"
	}
	if state == "open" && mr.Draft {
		return "draft"
	}
	return state
}

func gitLabMergeable(mr vcs.GitLabMergeRequest) bool {
	if gitLabState(mr.State) != "open" || mr.SHA == "" || mr.Draft || mr.HasConflicts || !mr.BlockingDiscussionsResolved {
		return false
	}
	if mr.HeadPipeline != nil {
		// Merged-results pipelines use a synthetic SHA; GitLab's detailed status
		// decides whether that pipeline satisfies this merge request's rules.
		if mr.HeadPipeline.Status != "success" && mr.HeadPipeline.Status != "skipped" {
			return false
		}
	}
	// GitLab remains authoritative for approvals and protected-branch rules.
	return mr.DetailedMergeStatus == "mergeable"
}

func (h *Handler) gitLabHumanManager(r *http.Request, workspaceID pgtype.UUID) bool {
	if isMachineCredentialActor(r) {
		return false
	}
	userID := requestUserID(r)
	if userID == "" {
		return false
	}
	member, err := h.getWorkspaceMember(r.Context(), userID, uuidToString(workspaceID))
	return err == nil && roleAllowed(member.Role, "owner", "admin")
}

func (h *Handler) gitLabTaskMatches(r *http.Request, issue db.Issue, agentID pgtype.UUID) bool {
	if r.Header.Get("X-Actor-Source") != "task_token" {
		return false
	}
	agent, err := util.ParseUUID(r.Header.Get("X-Agent-ID"))
	if err != nil || agent != agentID {
		return false
	}
	taskID, err := util.ParseUUID(r.Header.Get("X-Task-ID"))
	if err != nil {
		return false
	}
	task, err := h.Queries.GetAgentTaskInWorkspace(r.Context(), db.GetAgentTaskInWorkspaceParams{ID: taskID, WorkspaceID: issue.WorkspaceID})
	if err != nil || task.AgentID != agentID || task.IssueID != issue.ID || isTerminalTaskStatus(task.Status) {
		return false
	}
	agentRow, err := h.Queries.GetAgentInWorkspace(r.Context(), db.GetAgentInWorkspaceParams{ID: agentID, WorkspaceID: issue.WorkspaceID})
	return err == nil && !agentRow.ArchivedAt.Valid
}

func validGitLabGrant(grant db.VcsMergeAuthorization, sha, targetBranch string, now time.Time) bool {
	return !grant.ConsumedAt.Valid && grant.ExpiresAt.Valid && grant.ExpiresAt.Time.After(now) && grant.HeadSha == sha && grant.TargetBranch == targetBranch
}

func (h *Handler) gitLabSnapshot(w http.ResponseWriter, r *http.Request, issue db.Issue, pr db.VcsPullRequest, mr vcs.GitLabMergeRequest) (GitLabMergeRequestResponse, bool) {
	manager := h.gitLabHumanManager(r, issue.WorkspaceID)
	out := GitLabMergeRequestResponse{
		PullRequestID: uuidToString(pr.ID), ConnectionID: uuidToString(pr.ConnectionID), ProjectPath: pr.RepoOwner + "/" + pr.RepoName,
		Number: mr.IID, Title: mr.Title, URL: mr.WebURL, State: gitLabState(mr.State), SourceBranch: mr.SourceBranch, TargetBranch: mr.TargetBranch,
		SHA: mr.SHA, DetailedMergeStatus: mr.DetailedMergeStatus, HasConflicts: mr.HasConflicts, Draft: mr.Draft,
		BlockingDiscussionsResolved: mr.BlockingDiscussionsResolved, MergeCommitSHA: strPtrOrNil(mr.MergeCommitSHA), CanAuthorize: manager,
	}
	if mr.HeadPipeline != nil {
		out.PipelineStatus = strPtrOrNil(mr.HeadPipeline.Status)
	}
	grant, err := h.Queries.GetVCSMergeAuthorization(r.Context(), db.GetVCSMergeAuthorizationParams{WorkspaceID: issue.WorkspaceID, IssueID: issue.ID, PullRequestID: pr.ID})
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusInternalServerError, "failed to load merge authorization")
		return out, false
	}
	allowed := manager
	if err == nil && validGitLabGrant(grant, mr.SHA, mr.TargetBranch, time.Now()) {
		out.Authorization = &GitLabMergeAuthorizationResponse{AgentID: uuidToString(grant.AgentID), SHA: grant.HeadSha, ExpiresAt: timestampToString(grant.ExpiresAt), Squash: grant.Squash, RemoveSourceBranch: grant.RemoveSourceBranch}
		if !manager && h.gitLabTaskMatches(r, issue, grant.AgentID) {
			allowed = true
			out.AuthorizationSource = strPtrOrNil("mr")
		}
	}
	if !manager {
		persistent, err := h.gitLabPersistentTaskPermission(r, issue, pr, mr.TargetBranch, false, mr.ForceRemoveSourceBranch)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to load agent merge permissions")
			return out, false
		}
		if persistent {
			allowed = true
			out.AuthorizationSource = strPtrOrNil("agent")
		}
	}
	out.CanMerge = allowed && gitLabMergeable(mr)
	return out, true
}

func writeGitLabAPIError(w http.ResponseWriter, err error) {
	var apiErr *vcs.GitLabAPIError
	if errors.As(err, &apiErr) {
		switch apiErr.StatusCode {
		case http.StatusUnauthorized, http.StatusForbidden:
			writeError(w, http.StatusForbidden, "GitLab rejected the operation; check token permissions and project rules")
			return
		case http.StatusNotFound:
			writeError(w, http.StatusNotFound, "GitLab merge request not found")
			return
		case http.StatusConflict, http.StatusMethodNotAllowed, http.StatusUnprocessableEntity:
			writeError(w, http.StatusConflict, "GitLab merge request cannot be merged; refresh and check SHA, approvals, pipeline and branch rules")
			return
		}
	}
	writeError(w, http.StatusBadGateway, "GitLab request failed")
}

func (h *Handler) saveGitLabMR(w http.ResponseWriter, r *http.Request, conn db.VcsConnection, project string, mr vcs.GitLabMergeRequest) (db.VcsPullRequest, bool) {
	i := strings.LastIndex(project, "/")
	if i <= 0 || mr.IID <= 0 || mr.SHA == "" {
		writeError(w, http.StatusBadGateway, "invalid GitLab merge request")
		return db.VcsPullRequest{}, false
	}
	previous, previousErr := h.Queries.GetVCSPullRequestByKey(r.Context(), db.GetVCSPullRequestByKeyParams{ConnectionID: conn.ID, RepoOwner: project[:i], RepoName: project[i+1:], PrNumber: mr.IID})
	if previousErr != nil && !errors.Is(previousErr, pgx.ErrNoRows) {
		writeError(w, http.StatusInternalServerError, "failed to load merge request")
		return db.VcsPullRequest{}, false
	}
	pr, err := h.Queries.UpsertVCSPullRequest(r.Context(), db.UpsertVCSPullRequestParams{
		WorkspaceID: conn.WorkspaceID, ConnectionID: conn.ID, Provider: "gitlab", RepoOwner: project[:i], RepoName: project[i+1:], PrNumber: mr.IID,
		Title: mr.Title, State: gitLabMirrorState(mr), HtmlUrl: mr.WebURL, Branch: strToText(mr.SourceBranch), AuthorLogin: strToText(mr.AuthorLogin),
		AuthorAvatarUrl: strToText(mr.AuthorAvatarURL), MergedAt: parseGHTime(mr.MergedAt), ClosedAt: parseGHTime(mr.ClosedAt),
		PrCreatedAt: parseGHTimeRequired(mr.CreatedAt), PrUpdatedAt: parseGHTimeRequired(mr.UpdatedAt), HeadSha: mr.SHA,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save merge request")
		return pr, false
	}
	if err := h.Queries.InvalidateVCSMergeAuthorization(r.Context(), db.InvalidateVCSMergeAuthorizationParams{WorkspaceID: conn.WorkspaceID, PullRequestID: pr.ID, HeadSha: mr.SHA, TargetBranch: mr.TargetBranch}); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to invalidate merge authorization")
		return pr, false
	}
	if pr.State == "merged" && previous.State != "merged" {
		ids, err := h.Queries.ListIssueIDsForVCSPullRequest(r.Context(), pr.ID)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to refresh linked issues")
			return pr, false
		}
		for _, id := range ids {
			h.maybeAutoCompleteIssue(r.Context(), conn.WorkspaceID, id, nil)
			h.publishIssuePullRequestsChanged(uuidToString(conn.WorkspaceID), id)
		}
	}
	return pr, true
}

func (h *Handler) fetchGitLabMR(w http.ResponseWriter, r *http.Request, conn db.VcsConnection, project string, iid int32) (vcs.GitLabMergeRequest, bool) {
	token, err := h.openVCSSecret(conn.AccessTokenEncrypted)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to decrypt token")
		return vcs.GitLabMergeRequest{}, false
	}
	mr, err := vcs.GetGitLabMergeRequest(r.Context(), conn.InstanceUrl, token, project, iid)
	if err != nil {
		writeGitLabAPIError(w, err)
		return mr, false
	}
	if mr.IID != iid {
		writeError(w, http.StatusBadGateway, "GitLab merge request identity mismatch")
		return mr, false
	}
	return mr, true
}

func (h *Handler) linkGitLabMRURL(w http.ResponseWriter, r *http.Request, issue db.Issue, rawURL string) (db.VcsPullRequest, vcs.GitLabMergeRequest, bool) {
	connections, err := h.Queries.ListVCSConnectionsByWorkspace(r.Context(), issue.WorkspaceID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load connections")
		return db.VcsPullRequest{}, vcs.GitLabMergeRequest{}, false
	}
	for _, conn := range connections {
		if conn.Provider != "gitlab" {
			continue
		}
		project, iid, matches := parseGitLabMergeRequestURL(conn.InstanceUrl, rawURL)
		if !matches {
			continue
		}
		mr, ok := h.fetchGitLabMR(w, r, conn, project, iid)
		if !ok {
			return db.VcsPullRequest{}, mr, false
		}
		pr, ok := h.saveGitLabMR(w, r, conn, project, mr)
		if !ok {
			return pr, mr, false
		}
		userID, _ := requireUserID(w, r)
		_, err = h.Queries.LinkIssueToVCSPullRequestManually(r.Context(), db.LinkIssueToVCSPullRequestManuallyParams{IssueID: issue.ID, PullRequestID: pr.ID, LinkedByID: parseUUID(userID)})
		if err == nil {
			err = h.Queries.DeletePullRequestExclusion(r.Context(), db.DeletePullRequestExclusionParams{IssueID: issue.ID, PullRequestID: pr.ID})
		}
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to link merge request")
			return pr, mr, false
		}
		if pr.State == "merged" {
			h.maybeAutoCompleteIssue(r.Context(), issue.WorkspaceID, issue.ID, nil)
		}
		h.publishIssuePullRequestsChanged(uuidToString(issue.WorkspaceID), issue.ID)
		return pr, mr, true
	}
	writeError(w, http.StatusBadRequest, "merge request URL must match a GitLab connection in this workspace")
	return db.VcsPullRequest{}, vcs.GitLabMergeRequest{}, false
}

func (h *Handler) LinkGitLabMergeRequest(w http.ResponseWriter, r *http.Request) {
	if !h.requireVCSReady(w) {
		return
	}
	issue, ok := h.loadIssueForUser(w, r, chi.URLParam(r, "id"))
	if !ok {
		return
	}
	var req struct {
		URL string `json:"url"`
	}
	if json.NewDecoder(r.Body).Decode(&req) != nil || strings.TrimSpace(req.URL) == "" {
		writeError(w, http.StatusBadRequest, "url is required")
		return
	}
	pr, mr, ok := h.linkGitLabMRURL(w, r, issue, req.URL)
	if !ok {
		return
	}
	h.finishGitLabRefresh(w, r, issue, pr, mr)
}

func (h *Handler) loadFreshGitLabMR(w http.ResponseWriter, r *http.Request) (db.Issue, db.VcsPullRequest, db.VcsConnection, vcs.GitLabMergeRequest, bool) {
	var issue db.Issue
	var pr db.VcsPullRequest
	var conn db.VcsConnection
	var mr vcs.GitLabMergeRequest
	if !h.requireVCSReady(w) {
		return issue, pr, conn, mr, false
	}
	issue, ok := h.loadIssueForUser(w, r, chi.URLParam(r, "id"))
	if !ok {
		return issue, pr, conn, mr, false
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "pullRequestId"), "pull request id")
	if !ok {
		return issue, pr, conn, mr, false
	}
	pr, err := h.Queries.GetGitLabPullRequestForIssue(r.Context(), db.GetGitLabPullRequestForIssueParams{WorkspaceID: issue.WorkspaceID, IssueID: issue.ID, ID: id})
	if err != nil {
		writeError(w, http.StatusNotFound, "GitLab merge request not linked to this issue")
		return issue, pr, conn, mr, false
	}
	conn, err = h.Queries.GetVCSConnectionByID(r.Context(), pr.ConnectionID)
	if err != nil || conn.WorkspaceID != issue.WorkspaceID || conn.Provider != "gitlab" {
		writeError(w, http.StatusNotFound, "GitLab connection not found")
		return issue, pr, conn, mr, false
	}
	project := pr.RepoOwner + "/" + pr.RepoName
	mr, ok = h.fetchGitLabMR(w, r, conn, project, pr.PrNumber)
	if !ok {
		return issue, pr, conn, mr, false
	}
	pr, ok = h.saveGitLabMR(w, r, conn, project, mr)
	if !ok {
		return issue, pr, conn, mr, false
	}
	return issue, pr, conn, mr, true
}

func (h *Handler) finishGitLabRefresh(w http.ResponseWriter, r *http.Request, issue db.Issue, pr db.VcsPullRequest, mr vcs.GitLabMergeRequest) {
	out, ok := h.gitLabSnapshot(w, r, issue, pr, mr)
	if !ok {
		return
	}
	h.publishIssuePullRequestsChanged(uuidToString(issue.WorkspaceID), issue.ID)
	writeJSON(w, http.StatusOK, out)
}

func (h *Handler) GetGitLabMergeRequest(w http.ResponseWriter, r *http.Request) {
	issue, pr, _, mr, ok := h.loadFreshGitLabMR(w, r)
	if !ok {
		return
	}
	h.finishGitLabRefresh(w, r, issue, pr, mr)
}

func (h *Handler) AuthorizeGitLabMergeRequest(w http.ResponseWriter, r *http.Request) {
	// Reject machine credentials before performing any provider operation.
	if isMachineCredentialActor(r) {
		writeError(w, http.StatusForbidden, "only human managers can authorize a merge")
		return
	}
	issue, pr, _, mr, ok := h.loadFreshGitLabMR(w, r)
	if !ok {
		return
	}
	if !h.requireVCSHumanManager(w, r, uuidToString(issue.WorkspaceID)) {
		return
	}
	var req gitLabMergeRequestInput
	if json.NewDecoder(r.Body).Decode(&req) != nil || req.SHA == "" {
		writeError(w, http.StatusBadRequest, "sha and agent_id are required")
		return
	}
	agentID, ok := parseUUIDOrBadRequest(w, req.AgentID, "agent_id")
	if !ok {
		return
	}
	if _, err := h.Queries.GetAgentInWorkspace(r.Context(), db.GetAgentInWorkspaceParams{ID: agentID, WorkspaceID: issue.WorkspaceID}); err != nil {
		writeError(w, http.StatusNotFound, "agent not found in workspace")
		return
	}
	if mr.ForceRemoveSourceBranch && !req.RemoveSourceBranch {
		writeError(w, http.StatusConflict, "GitLab project requires source branch removal; explicitly allow it before authorizing")
		return
	}
	if req.SHA != mr.SHA || gitLabState(mr.State) != "open" {
		writeError(w, http.StatusConflict, "merge request SHA or state changed")
		return
	}
	userID, _ := requireUserID(w, r)
	_, err := h.Queries.UpsertVCSMergeAuthorization(r.Context(), db.UpsertVCSMergeAuthorizationParams{WorkspaceID: issue.WorkspaceID, IssueID: issue.ID, PullRequestID: pr.ID, AgentID: agentID, HeadSha: req.SHA, AuthorizedByID: parseUUID(userID), Squash: req.Squash, RemoveSourceBranch: req.RemoveSourceBranch, TargetBranch: mr.TargetBranch})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to authorize merge")
		return
	}
	h.finishGitLabRefresh(w, r, issue, pr, mr)
}

func (h *Handler) RevokeGitLabMergeAuthorization(w http.ResponseWriter, r *http.Request) {
	if !h.requireVCSReady(w) {
		return
	}
	issue, ok := h.loadIssueForUser(w, r, chi.URLParam(r, "id"))
	if !ok {
		return
	}
	if !h.requireVCSHumanManager(w, r, uuidToString(issue.WorkspaceID)) {
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "pullRequestId"), "pull request id")
	if !ok {
		return
	}
	if _, err := h.Queries.GetGitLabPullRequestForIssue(r.Context(), db.GetGitLabPullRequestForIssueParams{WorkspaceID: issue.WorkspaceID, IssueID: issue.ID, ID: id}); err != nil {
		writeError(w, http.StatusNotFound, "GitLab merge request not linked to this issue")
		return
	}
	if err := h.Queries.RevokeVCSMergeAuthorization(r.Context(), db.RevokeVCSMergeAuthorizationParams{WorkspaceID: issue.WorkspaceID, IssueID: issue.ID, PullRequestID: id}); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to revoke merge authorization")
		return
	}
	h.publishIssuePullRequestsChanged(uuidToString(issue.WorkspaceID), issue.ID)
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) MergeGitLabMergeRequest(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("X-Actor-Source") == "cloud_pat" {
		writeError(w, http.StatusForbidden, "cloud agent credentials cannot merge")
		return
	}
	issue, pr, conn, mr, ok := h.loadFreshGitLabMR(w, r)
	if !ok {
		return
	}
	var req gitLabMergeRequestInput
	if json.NewDecoder(r.Body).Decode(&req) != nil || req.SHA == "" {
		writeError(w, http.StatusBadRequest, "sha is required")
		return
	}
	manager := h.gitLabHumanManager(r, issue.WorkspaceID)
	persistent := false
	if !manager {
		var err error
		persistent, err = h.gitLabPersistentTaskPermission(r, issue, pr, mr.TargetBranch, req.Squash, req.RemoveSourceBranch)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to load agent merge permissions")
			return
		}
		if !persistent {
			grant, err := h.Queries.GetVCSMergeAuthorization(r.Context(), db.GetVCSMergeAuthorizationParams{WorkspaceID: issue.WorkspaceID, IssueID: issue.ID, PullRequestID: pr.ID})
			if err != nil || !validGitLabGrant(grant, mr.SHA, mr.TargetBranch, time.Now()) || !h.gitLabTaskMatches(r, issue, grant.AgentID) || grant.Squash != req.Squash || grant.RemoveSourceBranch != req.RemoveSourceBranch {
				writeError(w, http.StatusForbidden, "explicit authorization for this agent, task, merge request, SHA and flags is required")
				return
			}
		}
	}
	if req.SHA != mr.SHA {
		writeError(w, http.StatusConflict, "merge request SHA changed; refresh before merging")
		return
	}
	if mr.ForceRemoveSourceBranch && !req.RemoveSourceBranch {
		writeError(w, http.StatusConflict, "GitLab project requires source branch removal; explicitly allow it before merging")
		return
	}
	if !gitLabMergeable(mr) {
		writeError(w, http.StatusConflict, "merge request is not mergeable; check conflicts, draft, discussions, approvals and pipeline")
		return
	}
	token, err := h.openVCSSecret(conn.AccessTokenEncrypted)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to decrypt token")
		return
	}
	merged, err := vcs.MergeGitLabMergeRequest(r.Context(), conn.InstanceUrl, token, pr.RepoOwner+"/"+pr.RepoName, pr.PrNumber, vcs.GitLabMergeOptions{SHA: req.SHA, Squash: req.Squash, RemoveSourceBranch: req.RemoveSourceBranch})
	if err != nil {
		writeGitLabAPIError(w, err)
		return
	}
	if merged.IID != pr.PrNumber {
		writeError(w, http.StatusBadGateway, "GitLab merge request identity mismatch")
		return
	}
	pr, ok = h.saveGitLabMR(w, r, conn, pr.RepoOwner+"/"+pr.RepoName, merged)
	if !ok {
		return
	}
	if gitLabState(merged.State) == "merged" && !persistent {
		if _, err := h.Queries.ConsumeVCSMergeAuthorization(r.Context(), db.ConsumeVCSMergeAuthorizationParams{WorkspaceID: issue.WorkspaceID, PullRequestID: pr.ID, HeadSha: req.SHA}); err != nil {
			writeError(w, http.StatusInternalServerError, "merge succeeded but authorization could not be consumed")
			return
		}
	}
	h.finishGitLabRefresh(w, r, issue, pr, merged)
}
