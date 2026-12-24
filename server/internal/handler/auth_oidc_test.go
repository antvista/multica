package handler

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/go-jose/go-jose/v4"
	"github.com/golang-jwt/jwt/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/analytics"
	"github.com/multica-ai/multica/server/internal/auth"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"golang.org/x/oauth2"
)

func configureOIDCTest(t *testing.T, issuer string) {
	t.Helper()
	t.Setenv("OIDC_ISSUER_URL", issuer)
	t.Setenv("OIDC_CLIENT_ID", "sso-client")
	t.Setenv("OIDC_CLIENT_SECRET", "sso-secret")
	t.Setenv("OIDC_REDIRECT_URI", "https://app.example.test/auth/callback")
}

func TestOIDCConfig(t *testing.T) {
	configureOIDCTest(t, "https://idp.example.test/realm")
	for _, tc := range []struct {
		name, key, value string
		valid            bool
	}{
		{"complete", "OIDC_CLIENT_ID", "sso-client", true},
		{"missing secret", "OIDC_CLIENT_SECRET", "", false},
		{"missing issuer", "OIDC_ISSUER_URL", "", false},
		{"insecure issuer", "OIDC_ISSUER_URL", "http://idp.example.test", false},
		{"insecure callback", "OIDC_REDIRECT_URI", "http://app.example.test/auth/callback", false},
		{"loopback development", "OIDC_ISSUER_URL", "http://127.0.0.1:1234/realm", true},
		{"credentials", "OIDC_ISSUER_URL", "https://user:pass@idp.example.test", false},
		{"fragment", "OIDC_REDIRECT_URI", "https://app.example.test/auth/callback#token", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv(tc.key, tc.value)
			_, err := oidcConfigFromEnv()
			if (err == nil) != tc.valid {
				t.Fatalf("valid=%v, error=%v", tc.valid, err)
			}
		})
	}
}

func TestOIDCTransaction(t *testing.T) {
	configureOIDCTest(t, "https://idp.example.test")
	cfg, _ := oidcConfigFromEnv()
	tx := oidcTransaction{State: "state", Nonce: "nonce", Verifier: "verifier", Issuer: cfg.Issuer, ClientID: cfg.ClientID, RedirectURI: cfg.RedirectURI, ExpiresAt: time.Now().Add(time.Minute).Unix()}
	encoded, err := encodeOIDCTransaction(tx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := decodeOIDCTransaction(encoded, cfg, "state"); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name, value, state string
		config             oidcConfig
	}{
		{"bad signature", encoded + "x", "state", cfg},
		{"bad state", encoded, "another", cfg},
		{"missing state", encoded, "", cfg},
		{"wrong client", encoded, "state", oidcConfig{Issuer: cfg.Issuer, ClientID: "other", RedirectURI: cfg.RedirectURI}},
		{"wrong issuer", encoded, "state", oidcConfig{Issuer: "https://other.example.test", ClientID: cfg.ClientID, RedirectURI: cfg.RedirectURI}},
		{"wrong callback", encoded, "state", oidcConfig{Issuer: cfg.Issuer, ClientID: cfg.ClientID, RedirectURI: "https://other.example.test/auth/callback"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := decodeOIDCTransaction(tc.value, tc.config, tc.state); err == nil {
				t.Fatal("accepted invalid transaction")
			}
		})
	}
	tx.ExpiresAt = time.Now().Add(-time.Second).Unix()
	expired, _ := encodeOIDCTransaction(tx)
	if _, err := decodeOIDCTransaction(expired, cfg, "state"); err == nil {
		t.Fatal("accepted expired transaction")
	}
}

type oidcTestDB struct {
	db.DBTX
	lookups, creates, updates     int
	newUser, invited, updateError bool
	email, name                   string
	avatar                        pgtype.Text
}

func (d *oidcTestDB) QueryRow(_ context.Context, sql string, args ...any) pgx.Row {
	d.lookups++
	if strings.HasPrefix(sql, "-- name: HasPendingInvitationForEmail") {
		return oidcTestRow{values: []any{d.invited}}
	}
	if strings.HasPrefix(sql, "-- name: GetUserByEmail") && d.newUser {
		return oidcTestRow{err: pgx.ErrNoRows}
	}
	if strings.HasPrefix(sql, "-- name: CreateUser") {
		d.creates++
		d.name, d.email = args[0].(string), args[1].(string)
		d.avatar = args[2].(pgtype.Text)
	} else if strings.HasPrefix(sql, "-- name: UpdateUser") {
		for _, arg := range args[3:] {
			if arg.(pgtype.Text).Valid {
				return oidcTestRow{err: errors.New("profile update overwrote preferences")}
			}
		}
		d.updates++
		if d.updateError {
			return oidcTestRow{err: errors.New("profile write failed")}
		}
		d.name = args[1].(string)
		if avatar := args[2].(pgtype.Text); avatar.Valid {
			d.avatar = avatar
		}
	} else {
		d.email = args[0].(string)
	}
	return oidcTestRow{values: []any{
		pgtype.UUID{Bytes: [16]byte{1}, Valid: true}, d.name, d.email,
		d.avatar, pgtype.Timestamptz{}, pgtype.Timestamptz{}, pgtype.Timestamptz{}, []byte("{}"),
		pgtype.Text{}, pgtype.Text{}, pgtype.Text{}, pgtype.Text{String: "zh-Hans", Valid: true}, "Local profile", pgtype.Text{String: "Asia/Shanghai", Valid: true},
	}}
}

type oidcTestRow struct {
	values []any
	err    error
}

func (r oidcTestRow) Scan(dest ...any) error {
	if r.err != nil {
		return r.err
	}
	if len(dest) != len(r.values) {
		return errors.New("unexpected query columns")
	}
	for i, v := range r.values {
		reflect.ValueOf(dest[i]).Elem().Set(reflect.ValueOf(v))
	}
	return nil
}

func TestOIDCLoginFlow(t *testing.T) {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	wrongKey, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name                                                                                                                                         string
		mutate                                                                                                                                       func(jwt.MapClaims)
		wrongKey, missingToken, invalidGrant, badState, noCookie, expiredCookie, replay                                                              bool
		newUser, invited                                                                                                                             bool
		cfg                                                                                                                                          Config
		want                                                                                                                                         int
		missingProfile, userinfoEmpty, userinfoError, userinfoWrongSubject, userinfoBadJSON, noUserinfoEndpoint, profileWriteError, unchangedProfile bool
		wantName, wantAvatar                                                                                                                         string
	}{
		{name: "existing user and cookies", want: 200},
		{name: "profile from matching userinfo", missingProfile: true, want: 200},
		{name: "userinfo supplements only missing avatar", mutate: func(c jwt.MapClaims) { delete(c, "picture"); c["name"] = "Token Name" }, wantName: "Token Name", want: 200},
		{name: "userinfo supplements only missing name", mutate: func(c jwt.MapClaims) { delete(c, "name"); c["picture"] = "https://cdn.example.test/token.png" }, wantAvatar: "https://cdn.example.test/token.png", want: 200},
		{name: "invalid identity skips userinfo", missingProfile: true, wrongKey: true, want: 400},
		{name: "userinfo subject mismatch prevents signup", missingProfile: true, userinfoWrongSubject: true, newUser: true, cfg: Config{AllowSignup: true}, want: 400},
		{name: "missing profile preserves local values", missingProfile: true, userinfoEmpty: true, wantName: "Local Name", wantAvatar: "https://cdn.example.test/local.png", want: 200},
		{name: "missing avatar preserves local avatar", mutate: func(c jwt.MapClaims) { delete(c, "picture") }, noUserinfoEndpoint: true, wantAvatar: "https://cdn.example.test/local.png", want: 200},
		{name: "missing name preserves local name", mutate: func(c jwt.MapClaims) { delete(c, "name") }, noUserinfoEndpoint: true, wantName: "Local Name", want: 200},
		{name: "userinfo unavailable", missingProfile: true, userinfoError: true, want: 502},
		{name: "userinfo belongs to another subject", missingProfile: true, userinfoWrongSubject: true, want: 400},
		{name: "userinfo malformed", missingProfile: true, userinfoBadJSON: true, want: 502},
		{name: "unsafe avatar URL", mutate: func(c jwt.MapClaims) { c["picture"] = "javascript:alert(1)" }, want: 502},
		{name: "profile write failure", profileWriteError: true, want: 500},
		{name: "unchanged profile avoids write", unchangedProfile: true, want: 200},
		{name: "new signup", newUser: true, cfg: Config{AllowSignup: true}, want: 200},
		{name: "signup prohibited", newUser: true, want: 403},
		{name: "domain rejected", newUser: true, cfg: Config{AllowSignup: true, AllowedEmailDomains: []string{"company.test"}}, want: 403},
		{name: "invitation allows signup", newUser: true, invited: true, want: 200},
		{name: "bad signature", wrongKey: true, want: 400},
		{name: "wrong issuer", mutate: func(c jwt.MapClaims) { c["iss"] = "https://other.example.test" }, want: 400},
		{name: "wrong audience", mutate: func(c jwt.MapClaims) { c["aud"] = "another-client" }, want: 400},
		{name: "wrong authorized party", mutate: func(c jwt.MapClaims) { c["azp"] = "another-client" }, want: 400},
		{name: "multiple audiences without authorized party", mutate: func(c jwt.MapClaims) { c["aud"] = []string{"sso-client", "other"} }, want: 400},
		{name: "multiple audiences with authorized party", mutate: func(c jwt.MapClaims) { c["aud"] = []string{"sso-client", "other"}; c["azp"] = "sso-client" }, want: 200},
		{name: "mismatched access token hash", mutate: func(c jwt.MapClaims) { c["at_hash"] = "incorrect-hash" }, want: 400},
		{name: "expired token", mutate: func(c jwt.MapClaims) { c["exp"] = time.Now().Add(-time.Hour).Unix() }, want: 400},
		{name: "wrong nonce", mutate: func(c jwt.MapClaims) { c["nonce"] = "another" }, want: 400},
		{name: "missing subject", mutate: func(c jwt.MapClaims) { delete(c, "sub") }, want: 400},
		{name: "unverified email", mutate: func(c jwt.MapClaims) { c["email_verified"] = false }, want: 403},
		{name: "missing email", mutate: func(c jwt.MapClaims) { delete(c, "email") }, want: 403},
		{name: "wrong email type", mutate: func(c jwt.MapClaims) { c["email"] = 42 }, want: 403},
		{name: "invalid email", mutate: func(c jwt.MapClaims) { c["email"] = "not-an-email" }, want: 403},
		{name: "missing token", missingToken: true, want: 400},
		{name: "invalid code", invalidGrant: true, want: 400},
		{name: "bad state", badState: true, want: 400},
		{name: "missing browser cookie", noCookie: true, want: 400},
		{name: "expired browser cookie", expiredCookie: true, want: 400},
		{name: "replayed code", replay: true, want: 200},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var provider *httptest.Server
			var nonce, challenge string
			exchanges, userinfoCalls := 0, 0
			provider = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				switch r.URL.Path {
				case "/.well-known/openid-configuration":
					metadata := map[string]any{"issuer": provider.URL, "authorization_endpoint": provider.URL + "/authorize", "token_endpoint": provider.URL + "/token", "jwks_uri": provider.URL + "/keys", "id_token_signing_alg_values_supported": []string{"RS256"}}
					if !tc.noUserinfoEndpoint {
						metadata["userinfo_endpoint"] = provider.URL + "/userinfo"
					}
					_ = json.NewEncoder(w).Encode(metadata)
				case "/keys":
					_ = json.NewEncoder(w).Encode(jose.JSONWebKeySet{Keys: []jose.JSONWebKey{{Key: &key.PublicKey, KeyID: "test-key", Algorithm: "RS256", Use: "sig"}}})
				case "/token":
					exchanges++
					_ = r.ParseForm()
					hash := sha256.Sum256([]byte(r.Form.Get("code_verifier")))
					clientID, secret, _ := r.BasicAuth()
					if clientID == "" {
						clientID, secret = r.Form.Get("client_id"), r.Form.Get("client_secret")
					}
					if clientID != "sso-client" || secret != "sso-secret" || r.Form.Get("redirect_uri") != "https://app.example.test/auth/callback" || base64.RawURLEncoding.EncodeToString(hash[:]) != challenge {
						t.Error("token exchange did not preserve client, callback, or PKCE")
					}
					if tc.invalidGrant || exchanges > 1 {
						w.WriteHeader(http.StatusBadRequest)
						_ = json.NewEncoder(w).Encode(map[string]string{"error": "invalid_grant"})
						return
					}
					claims := jwt.MapClaims{"iss": provider.URL, "aud": "sso-client", "sub": "subject-1", "exp": time.Now().Add(time.Hour).Unix(), "iat": time.Now().Unix(), "nonce": nonce, "email": " SSO@Example.Test ", "email_verified": true, "name": " Feishu Person ", "picture": "https://cdn.example.test/feishu-avatar.png"}
					if tc.missingProfile {
						delete(claims, "name")
						delete(claims, "picture")
					}
					if tc.mutate != nil {
						tc.mutate(claims)
					}
					signingKey := key
					if tc.wrongKey {
						signingKey = wrongKey
					}
					token := jwt.NewWithClaims(jwt.SigningMethodRS256, claims)
					token.Header["kid"] = "test-key"
					signed, err := token.SignedString(signingKey)
					if err != nil {
						t.Error(err)
					}
					if tc.missingToken {
						signed = ""
					}
					_ = json.NewEncoder(w).Encode(map[string]any{"access_token": "access-token", "token_type": "Bearer", "id_token": signed})
				case "/userinfo":
					userinfoCalls++
					if r.Header.Get("Authorization") != "Bearer access-token" {
						t.Error("userinfo missing authorized token")
					}
					if tc.userinfoError {
						w.WriteHeader(http.StatusServiceUnavailable)
						return
					}
					if tc.userinfoBadJSON {
						_, _ = w.Write([]byte("invalid-json"))
						return
					}
					info := map[string]any{"sub": "subject-1", "name": " Feishu Person ", "picture": "https://cdn.example.test/feishu-avatar.png"}
					if tc.userinfoEmpty {
						delete(info, "name")
						delete(info, "picture")
					}
					if tc.userinfoWrongSubject {
						info["sub"] = "another-subject"
					}
					_ = json.NewEncoder(w).Encode(info)
				default:
					t.Errorf("unexpected provider request: %s", r.URL.Path)
					w.WriteHeader(http.StatusNotFound)
				}
			}))
			defer provider.Close()
			configureOIDCTest(t, provider.URL)
			database := &oidcTestDB{newUser: tc.newUser, invited: tc.invited, updateError: tc.profileWriteError, name: "Local Name", avatar: pgtype.Text{String: "https://cdn.example.test/local.png", Valid: true}}
			if tc.unchangedProfile {
				database.name = "Feishu Person"
				database.avatar.String = "https://cdn.example.test/feishu-avatar.png"
			}
			h := &Handler{cfg: tc.cfg, Queries: db.New(database), Analytics: analytics.NoopClient{}}
			start := httptest.NewRecorder()
			h.StartOIDCLogin(start, httptest.NewRequest(http.MethodPost, "/auth/oidc/start", nil))
			if start.Code != 200 {
				t.Fatalf("start failed: %d %s", start.Code, start.Body.String())
			}
			var out struct {
				URL   string `json:"authorization_url"`
				State string `json:"state"`
			}
			if err := json.Unmarshal(start.Body.Bytes(), &out); err != nil {
				t.Fatal(err)
			}
			authorizeURL, err := url.Parse(out.URL)
			if err != nil {
				t.Fatal(err)
			}
			params := authorizeURL.Query()
			nonce, challenge = params.Get("nonce"), params.Get("code_challenge")
			if params.Get("code_challenge_method") != "S256" || params.Get("scope") != "openid email profile" || params.Get("state") != out.State || nonce == "" || challenge == "" || params.Get("client_secret") != "" {
				t.Fatalf("invalid authorization URL: %s", out.URL)
			}
			cookies := start.Result().Cookies()
			if len(cookies) != 1 || cookies[0].Name != oidcCookieName || !cookies[0].HttpOnly || !cookies[0].Secure || cookies[0].SameSite != http.SameSiteLaxMode || cookies[0].MaxAge != 600 || cookies[0].Domain != "" {
				t.Fatalf("unsafe transaction cookie: %v", cookies)
			}
			if tc.expiredCookie {
				cfg, _ := oidcConfigFromEnv()
				tx, _ := decodeOIDCTransaction(cookies[0].Value, cfg, out.State)
				tx.ExpiresAt = time.Now().Add(-time.Second).Unix()
				cookies[0].Value, _ = encodeOIDCTransaction(tx)
			}
			state := out.State
			if tc.badState {
				state = "wrong"
			}
			call := func() *httptest.ResponseRecorder {
				body, _ := json.Marshal(map[string]string{"code": "test-code", "state": state})
				req := httptest.NewRequest(http.MethodPost, "/auth/oidc", strings.NewReader(string(body)))
				if !tc.noCookie {
					req.AddCookie(cookies[0])
				}
				w := httptest.NewRecorder()
				h.OIDCLogin(w, req)
				return w
			}
			w := call()
			if w.Code != tc.want {
				t.Fatalf("got %d %s, want %d", w.Code, w.Body.String(), tc.want)
			}
			var authCookie, csrfCookie, cleared bool
			for _, c := range w.Result().Cookies() {
				if c.Name == auth.AuthCookieName {
					authCookie = true
				}
				if c.Name == auth.CSRFCookieName {
					csrfCookie = true
				}
				if c.Name == oidcCookieName && c.MaxAge < 0 {
					cleared = true
				}
			}
			if tc.want == 200 {
				if !authCookie || !csrfCookie || !cleared {
					t.Fatal("successful SSO must establish auth/CSRF cookies and clear transaction")
				}
				var login LoginResponse
				if json.Unmarshal(w.Body.Bytes(), &login) != nil || login.Token == "" || login.User.Email != "sso@example.test" {
					t.Fatalf("invalid login result: %s", w.Body.String())
				}
				wantName, wantAvatar := tc.wantName, tc.wantAvatar
				if wantName == "" {
					wantName = "Feishu Person"
				}
				if wantAvatar == "" {
					wantAvatar = "https://cdn.example.test/feishu-avatar.png"
				}
				if login.User.Name != wantName || login.User.AvatarURL == nil || *login.User.AvatarURL != wantAvatar || database.name != wantName || database.avatar.String != wantAvatar {
					t.Fatal("SSO profile was not persisted and returned")
				}
				if login.User.Language == nil || *login.User.Language != "zh-Hans" || login.User.Timezone == nil || *login.User.Timezone != "Asia/Shanghai" || login.User.ProfileDescription != "Local profile" {
					t.Fatal("SSO profile update lost local preferences")
				}
				jwtToken, err := jwt.Parse(login.Token, func(_ *jwt.Token) (any, error) { return auth.JWTSecret(), nil }, jwt.WithValidMethods([]string{"HS256"}))
				if err != nil || !jwtToken.Valid || jwtToken.Claims.(jwt.MapClaims)["name"] != wantName {
					t.Fatal("JWT does not use the saved real name")
				}
				wantUpdates := 1
				if tc.unchangedProfile || (tc.missingProfile && tc.userinfoEmpty) {
					wantUpdates = 0
				}
				if database.updates != wantUpdates {
					t.Fatalf("profile writes: got %d want %d", database.updates, wantUpdates)
				}
				if tc.newUser && database.creates != 1 {
					t.Fatal("new SSO user was not created once")
				}
			} else {
				if userinfoCalls != 0 && !(tc.userinfoError || tc.userinfoWrongSubject || tc.userinfoBadJSON) {
					t.Fatal("invalid identity reached userinfo")
				}
				if authCookie || database.creates != 0 {
					t.Fatal("rejected login established a session or account")
				}
				if tc.want == 400 && database.lookups != 0 {
					t.Fatal("invalid identity reached database")
				}
			}
			if tc.want == 200 || tc.userinfoError || tc.userinfoWrongSubject || tc.userinfoBadJSON {
				wantCalls := 0
				if !tc.noUserinfoEndpoint && (tc.missingProfile || strings.HasPrefix(tc.name, "userinfo supplements")) {
					wantCalls = 1
				}
				if userinfoCalls != wantCalls {
					t.Fatalf("userinfo calls: got %d want %d", userinfoCalls, wantCalls)
				}
			}
			if tc.badState || tc.noCookie || tc.expiredCookie {
				if exchanges != 0 {
					t.Fatal("invalid browser transaction reached provider")
				}
			}
			if tc.replay {
				if replay := call(); replay.Code != 400 {
					t.Fatalf("replay accepted: %d", replay.Code)
				}
			}
		})
	}
}

func TestOIDCHTTPRedirects(t *testing.T) {
	client := oidcHTTPContext(context.Background()).Value(oauth2.HTTPClient).(*http.Client)
	for _, tc := range []struct {
		name, source, target string
		allowed              bool
	}{
		{"HTTPS", "https://idp.example.test", "https://login.example.test", true},
		{"TLS downgrade", "https://idp.example.test", "http://idp.example.test", false},
		{"loopback downgrade", "https://idp.example.test", "http://127.0.0.1", false},
		{"loopback development", "http://127.0.0.1", "http://localhost", true},
		{"HTTP escape", "http://127.0.0.1", "http://idp.example.test", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			source, _ := http.NewRequest(http.MethodGet, tc.source, nil)
			target, _ := http.NewRequest(http.MethodGet, tc.target, nil)
			if err := client.CheckRedirect(target, []*http.Request{source}); (err == nil) != tc.allowed {
				t.Fatalf("allowed=%v, err=%v", tc.allowed, err)
			}
		})
	}
}

func TestOIDCDiscoveryFailures(t *testing.T) {
	for _, field := range []string{"issuer", "authorization_endpoint", "token_endpoint", "jwks_uri", "userinfo_endpoint"} {
		t.Run(field, func(t *testing.T) {
			var provider *httptest.Server
			provider = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				metadata := map[string]any{"issuer": provider.URL, "authorization_endpoint": provider.URL + "/authorize", "token_endpoint": provider.URL + "/token", "jwks_uri": provider.URL + "/keys", "id_token_signing_alg_values_supported": []string{"RS256"}}
				metadata[field] = "http://untrusted.example.test"
				_ = json.NewEncoder(w).Encode(metadata)
			}))
			defer provider.Close()
			configureOIDCTest(t, provider.URL)
			w := httptest.NewRecorder()
			(&Handler{}).StartOIDCLogin(w, httptest.NewRequest(http.MethodPost, "/auth/oidc/start", nil))
			if w.Code != http.StatusBadGateway || len(w.Result().Cookies()) != 0 {
				t.Fatalf("invalid Discovery accepted: %d %s", w.Code, w.Body.String())
			}
		})
	}
}

func TestOIDCDisabledAndPublicConfig(t *testing.T) {
	configureOIDCTest(t, "https://idp.example.test")
	h := &Handler{}
	w := httptest.NewRecorder()
	h.GetConfig(w, httptest.NewRequest(http.MethodGet, "/api/config", nil))
	var cfg AppConfig
	if json.Unmarshal(w.Body.Bytes(), &cfg) != nil || !cfg.OIDCEnabled {
		t.Fatal("SSO must be advertised when configured")
	}
	if strings.Contains(w.Body.String(), "sso-secret") || strings.Contains(w.Body.String(), "idp.example.test") {
		t.Fatal("public config leaked private OIDC configuration")
	}
	t.Setenv("OIDC_CLIENT_SECRET", "")
	for _, handler := range []http.HandlerFunc{h.StartOIDCLogin, h.OIDCLogin} {
		w := httptest.NewRecorder()
		handler(w, httptest.NewRequest(http.MethodPost, "/auth/oidc", nil))
		if w.Code != http.StatusForbidden {
			t.Fatalf("disabled login returned %d", w.Code)
		}
	}
	w = httptest.NewRecorder()
	h.GetConfig(w, httptest.NewRequest(http.MethodGet, "/api/config", nil))
	if strings.Contains(w.Body.String(), `"oidc_enabled":true`) {
		t.Fatal("incomplete OIDC configuration advertised")
	}
}
