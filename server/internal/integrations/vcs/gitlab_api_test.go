package vcs

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestGetGitLabMergeRequest(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.EscapedPath() != "/gitlab/api/v4/projects/group%2Fsubgroup%2Frepo/merge_requests/42" {
			t.Errorf("unexpected request: %s %s", r.Method, r.URL.EscapedPath())
		}
		if r.Header.Get("PRIVATE-TOKEN") != "test-token" || r.Header.Get("Accept") != "application/json" {
			t.Error("missing API authentication or accept header")
		}
		_, _ = w.Write([]byte(`{"iid":42,"project_id":123,"title":"Fix","description":"Details","state":"opened",
			"web_url":"https://example.test/mr/42","source_branch":"feature","target_branch":"main","sha":"head",
			"detailed_merge_status":"ci_still_running","merge_commit_sha":null,"draft":true,"has_conflicts":true,
			"blocking_discussions_resolved":true,"squash":true,"should_remove_source_branch":true,
			"force_remove_source_branch":true,"head_pipeline":{"status":"running","sha":"head","web_url":"pipeline"},
			"author":{"username":"alice","avatar_url":"avatar"},"created_at":"created","updated_at":"updated",
			"merged_at":null,"closed_at":null}`))
	}))
	defer srv.Close()
	mr, err := GetGitLabMergeRequest(context.Background(), "  "+srv.URL+"/gitlab/  ", "test-token", "group/subgroup/repo", 42)
	if err != nil {
		t.Fatal(err)
	}
	if mr.IID != 42 || mr.ProjectID != 123 || mr.SHA != "head" || mr.State != "opened" ||
		mr.DetailedMergeStatus != "ci_still_running" || mr.AuthorLogin != "alice" || mr.AuthorAvatarURL != "avatar" ||
		mr.Title != "Fix" || mr.Description != "Details" || mr.SourceBranch != "feature" || mr.TargetBranch != "main" ||
		mr.CreatedAt != "created" || mr.UpdatedAt != "updated" || mr.MergedAt != "" || mr.ClosedAt != "" ||
		!mr.Draft || !mr.HasConflicts || !mr.BlockingDiscussionsResolved || !mr.Squash ||
		!mr.ShouldRemoveSourceBranch || !mr.ForceRemoveSourceBranch || mr.HeadPipeline == nil ||
		mr.HeadPipeline.Status != "running" || mr.HeadPipeline.SHA != "head" || mr.HeadPipeline.WebURL != "pipeline" {
		t.Fatalf("unexpected merge request: %+v", mr)
	}
}

func TestMergeGitLabMergeRequest(t *testing.T) {
	for _, flags := range []bool{false, true} {
		t.Run(fmt.Sprint(flags), func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodPut || r.URL.EscapedPath() != "/api/v4/projects/group%2Frepo/merge_requests/7/merge" {
					t.Errorf("unexpected request: %s %s", r.Method, r.URL.EscapedPath())
				}
				if r.Header.Get("PRIVATE-TOKEN") != "tok" || r.Header.Get("Content-Type") != "application/json" {
					t.Error("missing merge headers")
				}
				var body map[string]any
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
					t.Error(err)
				}
				if len(body) != 3 || body["sha"] != "expected-head" || body["squash"] != flags || body["should_remove_source_branch"] != flags {
					t.Errorf("unexpected merge body: %+v", body)
				}
				_, _ = w.Write([]byte(`{"iid":7,"state":"merged","sha":"expected-head","merge_commit_sha":"merged-sha","merged_at":"2026-12-29T01:00:00Z"}`))
			}))
			defer srv.Close()
			mr, err := MergeGitLabMergeRequest(context.Background(), srv.URL, "tok", "group/repo", 7,
				GitLabMergeOptions{SHA: "expected-head", Squash: flags, RemoveSourceBranch: flags})
			if err != nil || mr.State != "merged" || mr.MergeCommitSHA != "merged-sha" || mr.MergedAt == "" {
				t.Fatalf("merge result = %+v, err = %v", mr, err)
			}
		})
	}
}

func TestGitLabAPISafeStatusErrors(t *testing.T) {
	cases := []struct {
		status int
		code   string
	}{
		{401, "unauthorized"}, {403, "forbidden"}, {404, "not_found"}, {405, "not_mergeable"},
		{409, "sha_mismatch"}, {422, "unprocessable"}, {429, "rate_limited"},
		{500, "upstream_error"}, {502, "upstream_error"}, {503, "upstream_error"}, {400, "upstream_error"},
	}
	for _, tc := range cases {
		t.Run(fmt.Sprint(tc.status), func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(tc.status)
				_, _ = w.Write([]byte("sensitive-upstream-body token-secret https://user:password@example.test"))
			}))
			defer srv.Close()
			calls := []func() error{
				func() error {
					_, err := GetGitLabMergeRequest(context.Background(), srv.URL, "token-secret", "g/r", 1)
					return err
				},
				func() error {
					_, err := MergeGitLabMergeRequest(context.Background(), srv.URL, "token-secret", "g/r", 1, GitLabMergeOptions{SHA: "head"})
					return err
				},
			}
			for _, call := range calls {
				err := call()
				assertGitLabAPIError(t, err, tc.code, tc.status)
			}
		})
	}
}

func TestGitLabAPIInvalidResponses(t *testing.T) {
	for _, body := range []string{
		`not-json token-secret`, `{}`, `null`, `{"iid":1,"state":"opened"}`,
		`{"iid":1,"state":"opened","sha":" "}`, `{"iid":2,"state":"opened","sha":"head"}`,
		`{"iid":1,"sha":"head"}`, `{"iid":1,"state":"opened","sha":"head"} {}`,
	} {
		t.Run(body, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				_, _ = w.Write([]byte(body))
			}))
			defer srv.Close()
			_, err := GetGitLabMergeRequest(context.Background(), srv.URL, "token-secret", "g/r", 1)
			assertGitLabAPIError(t, err, "invalid_response", 0)
		})
	}
}

func TestGitLabAPIInvalidParameters(t *testing.T) {
	var requests atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
	}))
	defer srv.Close()
	for _, sha := range []string{"", "  "} {
		_, err := MergeGitLabMergeRequest(context.Background(), srv.URL, "token-secret", "g/r", 1, GitLabMergeOptions{SHA: sha})
		assertGitLabAPIError(t, err, "invalid_request", 0)
	}
	for _, instance := range []string{"", "ftp://example.test", "https://user:password@example.test", srv.URL + "?token=token-secret", srv.URL + "#fragment"} {
		_, err := GetGitLabMergeRequest(context.Background(), instance, "token-secret", "g/r", 1)
		assertGitLabAPIError(t, err, "invalid_instance", 0)
	}
	for _, project := range []string{"", " ", "/g/r", "g//r", "g/../r"} {
		_, err := GetGitLabMergeRequest(context.Background(), srv.URL, "token-secret", project, 1)
		assertGitLabAPIError(t, err, "invalid_request", 0)
	}
	_, err := GetGitLabMergeRequest(context.Background(), srv.URL, "", "g/r", 1)
	assertGitLabAPIError(t, err, "invalid_request", 0)
	_, err = GetGitLabMergeRequest(context.Background(), srv.URL, "token-secret", "g/r", 0)
	assertGitLabAPIError(t, err, "invalid_request", 0)
	if requests.Load() != 0 {
		t.Fatalf("invalid input sent %d requests", requests.Load())
	}
}

func TestGitLabAPIRedirectDoesNotLeakToken(t *testing.T) {
	var leakedRequests atomic.Int32
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		leakedRequests.Add(1)
	}))
	defer target.Close()
	for _, status := range []int{http.StatusFound, http.StatusTemporaryRedirect, http.StatusPermanentRedirect} {
		t.Run(fmt.Sprint(status), func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				http.Redirect(w, r, target.URL+"/token-secret", status)
			}))
			defer srv.Close()
			_, err := GetGitLabMergeRequest(context.Background(), srv.URL, "token-secret", "g/r", 1)
			assertGitLabAPIError(t, err, "request_failed", 0)
			_, err = MergeGitLabMergeRequest(context.Background(), srv.URL, "token-secret", "g/r", 1, GitLabMergeOptions{SHA: "head"})
			assertGitLabAPIError(t, err, "request_failed", 0)
			p, _ := For("gitlab")
			_, err = p.ValidateToken(context.Background(), srv.URL, "token-secret")
			assertGitLabAPIError(t, err, "request_failed", 0)
		})
	}
	if leakedRequests.Load() != 0 {
		t.Fatalf("redirect target received %d requests", leakedRequests.Load())
	}
}

func TestGitLabAPISameOriginRedirectRejected(t *testing.T) {
	var requests atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		http.Redirect(w, r, "/redirect-target", http.StatusFound)
	}))
	defer srv.Close()
	_, err := GetGitLabMergeRequest(context.Background(), srv.URL, "token-secret", "g/r", 1)
	assertGitLabAPIError(t, err, "request_failed", 0)
	if requests.Load() != 1 {
		t.Fatalf("same-origin redirect followed: %d requests", requests.Load())
	}
}

func TestGitLabAPIStatesAndDraft(t *testing.T) {
	for _, state := range []string{"opened", "closed", "merged", "locked"} {
		t.Run(state, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				_, _ = fmt.Fprintf(w, `{"iid":1,"state":%q,"sha":"head","title":"Draft: fix","head_pipeline":null}`, state)
			}))
			defer srv.Close()
			mr, err := GetGitLabMergeRequest(context.Background(), srv.URL, "tok", "g/r", 1)
			if err != nil || mr.State != state || !mr.Draft || mr.HeadPipeline != nil {
				t.Fatalf("state result = %+v, err = %v", mr, err)
			}
		})
	}
}

func TestGitLabAPITransportFailure(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	srv.Close()
	_, err := GetGitLabMergeRequest(context.Background(), srv.URL, "token-secret", "g/r", 1)
	assertGitLabAPIError(t, err, "request_failed", 0)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, err = GetGitLabMergeRequest(ctx, srv.URL, "token-secret", "g/r", 1)
	assertGitLabAPIError(t, err, "request_failed", 0)
}

func TestGitLabValidateTokenSafeErrors(t *testing.T) {
	for _, status := range []int{401, 403, 500} {
		t.Run(fmt.Sprint(status), func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(status)
				_, _ = w.Write([]byte("sensitive-upstream-body token-secret"))
			}))
			defer srv.Close()
			p, _ := For("gitlab")
			_, err := p.ValidateToken(context.Background(), srv.URL, "token-secret")
			if status == 401 || status == 403 {
				if !errors.Is(err, ErrUnauthorized) {
					t.Fatalf("error = %v, want ErrUnauthorized", err)
				}
			} else {
				assertGitLabAPIError(t, err, "upstream_error", status)
			}
		})
	}
}

type gitLabErrorTransport struct{ err error }

func (t gitLabErrorTransport) RoundTrip(*http.Request) (*http.Response, error) {
	return nil, t.err
}

func TestGitLabValidateTokenPreservesTLSClassification(t *testing.T) {
	cert := &x509.Certificate{}
	cases := []struct {
		name  string
		cause error
	}{
		{"unknown_ca", x509.UnknownAuthorityError{Cert: cert}},
		{"hostname", x509.HostnameError{Certificate: cert, Host: "private.example"}},
		{"expired", &tls.CertificateVerificationError{Err: x509.CertificateInvalidError{Cert: cert, Reason: x509.Expired}}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			client := *gitLabAPIClient
			client.Transport = gitLabErrorTransport{err: tc.cause}
			original := gitLabAPIClient
			gitLabAPIClient = &client
			t.Cleanup(func() { gitLabAPIClient = original })
			_, err := (gitlabProvider{}).ValidateToken(context.Background(), "https://private.example", "token-secret")
			assertGitLabAPIError(t, err, "request_failed", 0)
			var unknownCA x509.UnknownAuthorityError
			var hostname x509.HostnameError
			var verification *tls.CertificateVerificationError
			classified := errors.As(err, &unknownCA) || errors.As(err, &hostname) || errors.As(err, &verification)
			if !classified {
				t.Fatalf("TLS error classification was lost: %v", err)
			}
		})
	}
}

func TestGitLabValidateTokenUntrustedTLS(t *testing.T) {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"username":"alice"}`))
	}))
	defer srv.Close()
	_, err := (gitlabProvider{}).ValidateToken(context.Background(), srv.URL, "token-secret")
	assertGitLabAPIError(t, err, "request_failed", 0)
	var unknownCA x509.UnknownAuthorityError
	if !errors.As(err, &unknownCA) {
		t.Fatalf("untrusted CA must remain classifiable: %v", err)
	}
}

func assertGitLabAPIError(t *testing.T, err error, code string, status int) {
	t.Helper()
	var apiErr *GitLabAPIError
	if !errors.As(err, &apiErr) || apiErr.Code != code || apiErr.StatusCode != status {
		t.Fatalf("error = %v, want %s (status %d)", err, code, status)
	}
	for _, secret := range []string{"token-secret", "sensitive-upstream-body", "password", "http://", "https://"} {
		if strings.Contains(err.Error(), secret) {
			t.Fatalf("error leaked sensitive data: %v", err)
		}
	}
}
