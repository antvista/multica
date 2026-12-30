package handler

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func signupInvitation(t *testing.T, email string) string {
	t.Helper()
	return dbfx.Insert(t, "workspace_invitation", testutil.Cols{
		"workspace_id":  parseUUID(testWorkspaceID),
		"inviter_id":    parseUUID(testUserID),
		"invitee_email": email,
		"role":          "member",
		"status":        "pending",
		"expires_at":    testutil.Raw("now() + interval '1 hour'"),
	})
}

func restrictSignupHandler(t *testing.T) *Handler {
	t.Helper()
	h := *testHandler
	h.cfg = Config{AllowSignup: false}
	return &h
}

func changeSignupInvitation(t *testing.T, id, state string) {
	t.Helper()
	switch state {
	case "pending":
	case "revoked":
		if _, err := testHandler.Queries.RevokeInvitation(context.Background(), parseUUID(id)); err != nil {
			t.Fatal(err)
		}
	case "expired":
		// Leave status pending to exercise expiry without relying on cleanup jobs.
		dbfx.Exec(t, `UPDATE workspace_invitation SET expires_at = now() - interval '1 hour' WHERE id = $1`, id)
	default:
		dbfx.Exec(t, `UPDATE workspace_invitation SET status = $2 WHERE id = $1`, id, state)
	}
}

func TestSignupInvitationGate(t *testing.T) {
	for _, state := range []string{"pending", "expired", "accepted", "declined", "revoked", "missing"} {
		t.Run(state, func(t *testing.T) {
			email := "invite-signup-" + state + "@example.com"
			if state != "missing" {
				id := signupInvitation(t, email)
				changeSignupInvitation(t, id, state)
			}
			h := restrictSignupHandler(t)
			err := h.checkSignupAllowed(context.Background(), strings.ToUpper(email), true)
			if state == "pending" {
				if err != nil {
					t.Fatalf("live invitation must allow signup: %v", err)
				}
			} else if !errors.Is(err, ErrSignupProhibited) {
				t.Fatalf("inactive invitation must not allow signup: %v", err)
			}
		})
	}
}

func TestFindOrCreateUserRechecksSignupInvitation(t *testing.T) {
	for _, state := range []string{"pending", "expired", "revoked", "declined", "accepted"} {
		t.Run(state, func(t *testing.T) {
			email := "invite-recheck-" + state + "@example.com"
			id := signupInvitation(t, email)
			dbfx.Cleanup(t, `DELETE FROM "user" WHERE email = $1`, email)
			h := restrictSignupHandler(t)
			if err := h.checkSignupAllowed(context.Background(), email, true); err != nil {
				t.Fatal(err)
			}
			changeSignupInvitation(t, id, state)
			_, isNew, err := h.findOrCreateUser(context.Background(), email)
			count := dbfx.Count(t, `SELECT count(*) FROM "user" WHERE email = $1`, email)
			if state != "pending" {
				if !errors.Is(err, ErrSignupProhibited) || isNew || count != 0 {
					t.Fatalf("invalidated invitation must not create an account: isNew=%t, count=%d, err=%v", isNew, count, err)
				}
				return
			}
			if err != nil || !isNew || count != 1 {
				t.Fatalf("expected one new account: isNew=%t, count=%d, err=%v", isNew, count, err)
			}
			if n := dbfx.Count(t, `SELECT count(*) FROM member WHERE user_id = (SELECT id FROM "user" WHERE email = $1)`, email); n != 0 {
				t.Fatal("signup must not accept the invitation or grant workspace membership")
			}
			changeSignupInvitation(t, id, "revoked")
			_, isNew, err = h.findOrCreateUser(context.Background(), email)
			if err != nil || isNew {
				t.Fatalf("revocation must not block the existing account: isNew=%t, err=%v", isNew, err)
			}
		})
	}
}

func TestGoogleLoginInvitationSignup(t *testing.T) {
	t.Setenv("GOOGLE_CLIENT_ID", "test-client")
	t.Setenv("GOOGLE_CLIENT_SECRET", "test-secret")
	for _, invited := range []bool{false, true} {
		t.Run(fmt.Sprintf("invited=%t", invited), func(t *testing.T) {
			email := fmt.Sprintf("google-invited-%t@other.com", invited)
			if invited {
				signupInvitation(t, email)
			}
			dbfx.Cleanup(t, `DELETE FROM "user" WHERE email = $1`, email)
			h := *testHandler
			h.cfg = Config{AllowSignup: true, AllowedEmailDomains: []string{"company.com"}}
			h.googleOAuthHTTPClient = &http.Client{Transport: googleRoundTripper(func(req *http.Request) (*http.Response, error) {
				switch req.URL.Host {
				case "oauth2.googleapis.com":
					return googleResponse(req, http.StatusOK, `{"access_token":"test-token"}`), nil
				case "www.googleapis.com":
					return googleResponse(req, http.StatusOK, fmt.Sprintf(`{"email":%q}`, " "+strings.ToUpper(email)+" ")), nil
				default:
					t.Fatalf("unexpected Google request: %s", req.URL)
					return nil, nil
				}
			})}
			want := http.StatusForbidden
			if invited {
				want = http.StatusOK
			}
			resp := testutil.Call(t, h.GoogleLogin, testutil.JSONRequest(http.MethodPost, "/auth/google", map[string]string{"code": "test-code", "redirect_uri": "http://localhost/auth/callback"})).Want(want)
			if invited {
				var login LoginResponse
				resp.JSON(&login)
				if login.Token == "" || login.User.Email != email {
					t.Fatalf("expected authenticated invited account, got %+v", login.User)
				}
			} else if len(resp.Result().Cookies()) != 0 || dbfx.Count(t, `SELECT count(*) FROM "user" WHERE email = $1`, email) != 0 {
				t.Fatal("uninvited user must not get an account or session")
			}
		})
	}
}

// Delegate every real query except the failing invitation lookup. This pins
// HTTP error handling and proves no account or session is created on failure.
type failingSignupInvitationDB struct{ db.DBTX }

func (m failingSignupInvitationDB) QueryRow(ctx context.Context, sql string, args ...interface{}) pgx.Row {
	if strings.HasPrefix(sql, "-- name: HasPendingInvitationForEmail :one\n") {
		return &mockRow{err: context.Canceled}
	}
	return m.DBTX.QueryRow(ctx, sql, args...)
}

func TestSignupInvitationLookupFailure(t *testing.T) {
	t.Setenv("GOOGLE_CLIENT_ID", "test-client")
	t.Setenv("GOOGLE_CLIENT_SECRET", "test-secret")
	t.Run("google", func(t *testing.T) {
		const path = "google"
		email := "invite-lookup-error-google@example.com"
		signupInvitation(t, email)
		h := *testHandler
		h.cfg = Config{AllowSignup: false}
		h.Queries = db.New(failingSignupInvitationDB{testPool})
		handler := h.GoogleLogin
		body := map[string]string{"code": "test-code", "redirect_uri": "http://localhost/auth/callback"}
		h.googleOAuthHTTPClient = &http.Client{Transport: googleRoundTripper(func(req *http.Request) (*http.Response, error) {
			switch req.URL.Host {
			case "oauth2.googleapis.com":
				return googleResponse(req, http.StatusOK, `{"access_token":"test-token"}`), nil
			case "www.googleapis.com":
				return googleResponse(req, http.StatusOK, fmt.Sprintf(`{"email":%q}`, email)), nil
			default:
				t.Fatalf("unexpected Google request: %s", req.URL)
				return nil, nil
			}
		})}

		dbfx.Cleanup(t, `DELETE FROM "user" WHERE email = $1`, email)
		resp := testutil.Call(t, handler, testutil.JSONRequest(http.MethodPost, "/auth/"+path, body)).Want(http.StatusInternalServerError)
		if len(resp.Result().Cookies()) != 0 || dbfx.Count(t, `SELECT count(*) FROM "user" WHERE email = $1`, email) != 0 {
			t.Fatal("invitation lookup failure must not create an account or session")
		}
	})
}
