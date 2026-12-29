package vcs

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// GitLabMergeOptions controls a merge guarded by the expected head SHA.
type GitLabMergeOptions struct {
	SHA                string `json:"sha"`
	Squash             bool   `json:"squash"`
	RemoveSourceBranch bool   `json:"should_remove_source_branch"`
}

// GitLabPipeline describes the merge request's head pipeline.
type GitLabPipeline struct {
	Status string `json:"status"`
	SHA    string `json:"sha"`
	WebURL string `json:"web_url"`
}

// GitLabMergeRequest contains GitLab's current mergeability and merge result.
// State and DetailedMergeStatus retain GitLab's API values.
type GitLabMergeRequest struct {
	IID                         int32           `json:"iid"`
	ProjectID                   int64           `json:"project_id"`
	Title                       string          `json:"title"`
	Description                 string          `json:"description"`
	State                       string          `json:"state"`
	WebURL                      string          `json:"web_url"`
	SourceBranch                string          `json:"source_branch"`
	TargetBranch                string          `json:"target_branch"`
	SHA                         string          `json:"sha"`
	DetailedMergeStatus         string          `json:"detailed_merge_status"`
	MergeCommitSHA              string          `json:"merge_commit_sha"`
	Draft                       bool            `json:"draft"`
	HasConflicts                bool            `json:"has_conflicts"`
	BlockingDiscussionsResolved bool            `json:"blocking_discussions_resolved"`
	Squash                      bool            `json:"squash"`
	ShouldRemoveSourceBranch    bool            `json:"should_remove_source_branch"`
	ForceRemoveSourceBranch     bool            `json:"force_remove_source_branch"`
	HeadPipeline                *GitLabPipeline `json:"head_pipeline"`
	AuthorLogin                 string          `json:"-"`
	AuthorAvatarURL             string          `json:"-"`
	CreatedAt                   string          `json:"created_at"`
	UpdatedAt                   string          `json:"updated_at"`
	MergedAt                    string          `json:"merged_at"`
	ClosedAt                    string          `json:"closed_at"`
}

// UnmarshalJSON maps GitLab's nested author into the adapter's identity fields.
func (m *GitLabMergeRequest) UnmarshalJSON(data []byte) error {
	type mergeRequest GitLabMergeRequest
	var wire struct {
		mergeRequest
		Author struct {
			Username  string `json:"username"`
			AvatarURL string `json:"avatar_url"`
		} `json:"author"`
		WorkInProgress bool `json:"work_in_progress"`
	}
	if err := json.Unmarshal(data, &wire); err != nil {
		return err
	}
	*m = GitLabMergeRequest(wire.mergeRequest)
	m.AuthorLogin = wire.Author.Username
	m.AuthorAvatarURL = wire.Author.AvatarURL
	m.Draft = m.Draft || wire.WorkInProgress || strings.HasPrefix(strings.ToLower(m.Title), "draft:")
	return nil
}

// GitLabAPIError exposes a safe error code and upstream HTTP status, never its body.
type GitLabAPIError struct {
	StatusCode int
	Code       string
	cause      error
}

// Unwrap preserves transport error classification without exposing it in Error.
func (e *GitLabAPIError) Unwrap() error { return e.cause }

// Error returns a fixed, credential-free message.
func (e *GitLabAPIError) Error() string {
	switch e.Code {
	case "unauthorized":
		return "gitlab: token unauthorized"
	case "forbidden":
		return "gitlab: access forbidden"
	case "not_found":
		return "gitlab: merge request not found"
	case "not_mergeable":
		return "gitlab: merge request cannot be merged"
	case "sha_mismatch":
		return "gitlab: merge request head SHA changed"
	case "unprocessable":
		return "gitlab: merge request rejected"
	case "rate_limited":
		return "gitlab: rate limit exceeded"
	case "invalid_instance":
		return "gitlab: invalid instance URL"
	case "invalid_request":
		return "gitlab: invalid request parameters"
	case "request_failed":
		return "gitlab: request failed"
	case "invalid_response":
		return "gitlab: invalid API response"
	default:
		return "gitlab: upstream API error"
	}
}

var gitLabAPIClient = &http.Client{
	Timeout: 15 * time.Second,
	// PRIVATE-TOKEN must never be forwarded, even on same-origin redirects.
	CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
		return errors.New("gitlab: redirects are not allowed")
	},
}

// GetGitLabMergeRequest fetches current state directly from the configured instance.
func GetGitLabMergeRequest(ctx context.Context, instanceURL, token, projectPath string, iid int32) (GitLabMergeRequest, error) {
	return gitLabMergeRequest(ctx, http.MethodGet, instanceURL, token, projectPath, iid, nil)
}

// MergeGitLabMergeRequest merges only if the head still matches opts.SHA.
func MergeGitLabMergeRequest(ctx context.Context, instanceURL, token, projectPath string, iid int32, opts GitLabMergeOptions) (GitLabMergeRequest, error) {
	if strings.TrimSpace(opts.SHA) == "" {
		return GitLabMergeRequest{}, &GitLabAPIError{Code: "invalid_request"}
	}
	return gitLabMergeRequest(ctx, http.MethodPut, instanceURL, token, projectPath, iid, &opts)
}

func gitLabMergeRequest(ctx context.Context, method, instanceURL, token, projectPath string, iid int32, opts *GitLabMergeOptions) (GitLabMergeRequest, error) {
	if iid <= 0 || strings.TrimSpace(projectPath) == "" {
		return GitLabMergeRequest{}, &GitLabAPIError{Code: "invalid_request"}
	}
	for _, part := range strings.Split(projectPath, "/") {
		if part == "" || part == "." || part == ".." {
			return GitLabMergeRequest{}, &GitLabAPIError{Code: "invalid_request"}
		}
	}
	endpoint := "/projects/" + url.PathEscape(projectPath) + "/merge_requests/" + strconv.FormatInt(int64(iid), 10)
	var body io.Reader
	if opts != nil {
		endpoint += "/merge"
		data, err := json.Marshal(opts)
		if err != nil {
			return GitLabMergeRequest{}, &GitLabAPIError{Code: "invalid_request"}
		}
		body = bytes.NewReader(data)
	}
	var mr GitLabMergeRequest
	if err := gitLabAPIRequest(ctx, method, instanceURL, token, endpoint, body, &mr); err != nil {
		return GitLabMergeRequest{}, err
	}
	if mr.IID != iid || strings.TrimSpace(mr.SHA) == "" || mr.State == "" {
		return GitLabMergeRequest{}, &GitLabAPIError{Code: "invalid_response"}
	}
	return mr, nil
}

func gitLabAPIRequest(ctx context.Context, method, instanceURL, token, endpoint string, body io.Reader, result any) error {
	base, err := url.Parse(NormalizeInstanceURL(instanceURL))
	if err != nil || base == nil || (base.Scheme != "https" && base.Scheme != "http") ||
		base.Hostname() == "" || base.User != nil || base.RawQuery != "" || base.ForceQuery ||
		base.Fragment != "" || base.Opaque != "" {
		return &GitLabAPIError{Code: "invalid_instance"}
	}
	if strings.TrimSpace(token) == "" {
		return &GitLabAPIError{Code: "invalid_request"}
	}
	req, err := http.NewRequestWithContext(ctx, method, base.String()+"/api/v4"+endpoint, body)
	if err != nil {
		return &GitLabAPIError{Code: "invalid_request"}
	}
	req.Header.Set("PRIVATE-TOKEN", token)
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := gitLabAPIClient.Do(req)
	if err != nil {
		return &GitLabAPIError{Code: "request_failed", cause: err}
	}
	defer resp.Body.Close()
	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		return gitLabStatusError(resp.StatusCode)
	}
	const maxResponseSize = 2 << 20
	decoder := json.NewDecoder(io.LimitReader(resp.Body, maxResponseSize))
	if err := decoder.Decode(result); err != nil {
		return &GitLabAPIError{Code: "invalid_response"}
	}
	var extra any
	if err := decoder.Decode(&extra); err != io.EOF {
		return &GitLabAPIError{Code: "invalid_response"}
	}
	return nil
}

func gitLabStatusError(status int) *GitLabAPIError {
	code := "upstream_error"
	switch status {
	case http.StatusUnauthorized:
		code = "unauthorized"
	case http.StatusForbidden:
		code = "forbidden"
	case http.StatusNotFound:
		code = "not_found"
	case http.StatusMethodNotAllowed:
		code = "not_mergeable"
	case http.StatusConflict:
		code = "sha_mismatch"
	case http.StatusUnprocessableEntity:
		code = "unprocessable"
	case http.StatusTooManyRequests:
		code = "rate_limited"
	default:
	}
	return &GitLabAPIError{StatusCode: status, Code: code}
}
