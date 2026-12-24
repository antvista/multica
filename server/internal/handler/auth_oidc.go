package handler

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/mail"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/analytics"
	"github.com/multica-ai/multica/server/internal/auth"
	obsmetrics "github.com/multica-ai/multica/server/internal/metrics"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"golang.org/x/oauth2"
)

const oidcCookieName = "multica_oidc"
const oidcTransactionTTL = 10 * time.Minute

type oidcConfig struct {
	Issuer, ClientID, ClientSecret, RedirectURI string
}

func oidcConfigFromEnv() (oidcConfig, error) {
	cfg := oidcConfig{
		Issuer:       strings.TrimSpace(os.Getenv("OIDC_ISSUER_URL")),
		ClientID:     strings.TrimSpace(os.Getenv("OIDC_CLIENT_ID")),
		ClientSecret: os.Getenv("OIDC_CLIENT_SECRET"),
		RedirectURI:  strings.TrimSpace(os.Getenv("OIDC_REDIRECT_URI")),
	}
	if cfg.Issuer == "" || cfg.ClientID == "" || cfg.ClientSecret == "" || cfg.RedirectURI == "" {
		return cfg, errors.New("OIDC is not configured")
	}
	for _, raw := range []string{cfg.Issuer, cfg.RedirectURI} {
		u, err := url.Parse(raw)
		if err != nil || u.Host == "" || u.User != nil || u.Fragment != "" ||
			(u.Scheme != "https" && !(u.Scheme == "http" && (u.Hostname() == "localhost" || u.Hostname() == "127.0.0.1" || u.Hostname() == "::1"))) {
			return cfg, errors.New("OIDC URLs must use HTTPS (HTTP is allowed only on loopback)")
		}
	}
	return cfg, nil
}

func oidcHTTPContext(ctx context.Context) context.Context {
	client := &http.Client{
		Timeout: 15 * time.Second,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 10 {
				return errors.New("too many OIDC redirects")
			}
			if req.URL.Scheme != "https" && !(via[0].URL.Scheme == "http" && req.URL.Scheme == "http" &&
				(req.URL.Hostname() == "localhost" || req.URL.Hostname() == "127.0.0.1" || req.URL.Hostname() == "::1")) {
				return errors.New("insecure OIDC redirect")
			}
			return nil
		},
	}
	return context.WithValue(ctx, oauth2.HTTPClient, client)
}

func (cfg oidcConfig) discover(ctx context.Context) (*oidc.Provider, *oauth2.Config, error) {
	provider, err := oidc.NewProvider(ctx, cfg.Issuer)
	if err != nil {
		return nil, nil, err
	}
	endpoint := provider.Endpoint()
	var metadata struct {
		JWKSURL     string `json:"jwks_uri"`
		UserInfoURL string `json:"userinfo_endpoint"`
	}
	if err := provider.Claims(&metadata); err != nil {
		return nil, nil, err
	}
	// Validate every endpoint that receives credentials or supplies identity data.
	endpoints := []string{endpoint.AuthURL, endpoint.TokenURL, metadata.JWKSURL}
	if metadata.UserInfoURL != "" {
		endpoints = append(endpoints, metadata.UserInfoURL)
	}
	for _, raw := range endpoints {
		u, err := url.Parse(raw)
		if err != nil || u.Host == "" || u.User != nil || u.Fragment != "" ||
			(u.Scheme != "https" && !(strings.HasPrefix(cfg.Issuer, "http://") && u.Scheme == "http" && (u.Hostname() == "localhost" || u.Hostname() == "127.0.0.1" || u.Hostname() == "::1"))) {
			return nil, nil, errors.New("invalid OIDC endpoint")
		}
	}
	return provider, &oauth2.Config{
		ClientID: cfg.ClientID, ClientSecret: cfg.ClientSecret,
		RedirectURL: cfg.RedirectURI, Endpoint: endpoint,
		Scopes: []string{oidc.ScopeOpenID, "email", "profile"},
	}, nil
}

type oidcTransaction struct {
	State       string `json:"state"`
	Nonce       string `json:"nonce"`
	Verifier    string `json:"verifier"`
	Issuer      string `json:"issuer"`
	ClientID    string `json:"client_id"`
	RedirectURI string `json:"redirect_uri"`
	ExpiresAt   int64  `json:"expires_at"`
}

func oidcRandom() (string, error) {
	var b [32]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b[:]), nil
}

func oidcCookieSignature(payload string) []byte {
	mac := hmac.New(sha256.New, auth.JWTSecret())
	mac.Write([]byte("multica-oidc-transaction:" + payload))
	return mac.Sum(nil)
}

func encodeOIDCTransaction(tx oidcTransaction) (string, error) {
	body, err := json.Marshal(tx)
	if err != nil {
		return "", err
	}
	payload := base64.RawURLEncoding.EncodeToString(body)
	return payload + "." + base64.RawURLEncoding.EncodeToString(oidcCookieSignature(payload)), nil
}

func decodeOIDCTransaction(value string, cfg oidcConfig, state string) (oidcTransaction, error) {
	var tx oidcTransaction
	parts := strings.Split(value, ".")
	if len(parts) != 2 {
		return tx, errors.New("invalid OIDC transaction")
	}
	sig, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil || !hmac.Equal(sig, oidcCookieSignature(parts[0])) {
		return tx, errors.New("invalid OIDC transaction")
	}
	body, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil || json.Unmarshal(body, &tx) != nil || tx.ExpiresAt <= time.Now().Unix() ||
		tx.State == "" || subtle.ConstantTimeCompare([]byte(tx.State), []byte(state)) != 1 ||
		tx.Nonce == "" || tx.Verifier == "" || tx.Issuer != cfg.Issuer || tx.ClientID != cfg.ClientID || tx.RedirectURI != cfg.RedirectURI {
		return tx, errors.New("invalid or expired OIDC transaction")
	}
	return tx, nil
}

func setOIDCTransactionCookie(w http.ResponseWriter, cfg oidcConfig, value string, maxAge int) {
	http.SetCookie(w, &http.Cookie{
		Name: oidcCookieName, Value: value, Path: "/auth/oidc",
		HttpOnly: true, Secure: strings.HasPrefix(cfg.RedirectURI, "https://"),
		SameSite: http.SameSiteLaxMode, MaxAge: maxAge,
	})
}

func (h *Handler) StartOIDCLogin(w http.ResponseWriter, r *http.Request) {
	cfg, err := oidcConfigFromEnv()
	if err != nil {
		writeFeatureDisabled(w, "oidc_login_not_configured", "SSO login is not configured")
		return
	}
	ctx, cancel := context.WithTimeout(oidcHTTPContext(r.Context()), 20*time.Second)
	defer cancel()
	_, oauthConfig, err := cfg.discover(ctx)
	if err != nil {
		writeError(w, http.StatusBadGateway, "SSO provider discovery failed")
		return
	}
	state, err := oidcRandom()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to start SSO login")
		return
	}
	nonce, err := oidcRandom()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to start SSO login")
		return
	}
	verifier, err := oidcRandom()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to start SSO login")
		return
	}
	state = "oidc." + state
	value, err := encodeOIDCTransaction(oidcTransaction{
		State: state, Nonce: nonce, Verifier: verifier,
		Issuer: cfg.Issuer, ClientID: cfg.ClientID, RedirectURI: cfg.RedirectURI,
		ExpiresAt: time.Now().Add(oidcTransactionTTL).Unix(),
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to start SSO login")
		return
	}
	setOIDCTransactionCookie(w, cfg, value, int(oidcTransactionTTL.Seconds()))
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]string{
		"state":             state,
		"authorization_url": oauthConfig.AuthCodeURL(state, oidc.Nonce(nonce), oauth2.S256ChallengeOption(verifier)),
	})
}

func (h *Handler) OIDCLogin(w http.ResponseWriter, r *http.Request) {
	cfg, err := oidcConfigFromEnv()
	if err != nil {
		writeFeatureDisabled(w, "oidc_login_not_configured", "SSO login is not configured")
		return
	}
	var req struct {
		Code  string `json:"code"`
		State string `json:"state"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&req) != nil || req.Code == "" || req.State == "" {
		writeError(w, http.StatusBadRequest, "code and state are required")
		return
	}
	cookie, err := r.Cookie(oidcCookieName)
	if err != nil {
		writeError(w, http.StatusBadRequest, "SSO login has expired; please sign in again")
		return
	}
	tx, err := decodeOIDCTransaction(cookie.Value, cfg, req.State)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid or expired SSO login; please sign in again")
		return
	}
	setOIDCTransactionCookie(w, cfg, "", -1)
	ctx, cancel := context.WithTimeout(oidcHTTPContext(r.Context()), 30*time.Second)
	defer cancel()
	provider, oauthConfig, err := cfg.discover(ctx)
	if err != nil {
		writeError(w, http.StatusBadGateway, "SSO provider discovery failed")
		return
	}
	token, err := oauthConfig.Exchange(ctx, req.Code, oauth2.VerifierOption(tx.Verifier))
	if err != nil {
		var exchangeErr *oauth2.RetrieveError
		if errors.As(err, &exchangeErr) && exchangeErr.ErrorCode == "invalid_grant" {
			writeErrorCode(w, http.StatusBadRequest, googleLoginCodeInvalidOAuthCode, "SSO authorization code is invalid or expired")
		} else {
			writeError(w, http.StatusBadGateway, "SSO token exchange failed")
		}
		return
	}
	rawIDToken, _ := token.Extra("id_token").(string)
	idToken, err := provider.Verifier(&oidc.Config{ClientID: cfg.ClientID}).Verify(ctx, rawIDToken)
	if err != nil || idToken.Issuer != cfg.Issuer || idToken.Subject == "" || subtle.ConstantTimeCompare([]byte(idToken.Nonce), []byte(tx.Nonce)) != 1 {
		writeError(w, http.StatusBadRequest, "invalid SSO identity token")
		return
	}
	if idToken.AccessTokenHash != "" && idToken.VerifyAccessToken(token.AccessToken) != nil {
		writeError(w, http.StatusBadRequest, "invalid SSO access token")
		return
	}
	var claims struct {
		Email           string `json:"email"`
		EmailVerified   bool   `json:"email_verified"`
		AuthorizedParty string `json:"azp"`
	}
	if idToken.Claims(&claims) != nil || !claims.EmailVerified {
		writeError(w, http.StatusForbidden, "SSO provider must supply a verified email address")
		return
	}
	if (claims.AuthorizedParty != "" && claims.AuthorizedParty != cfg.ClientID) || (len(idToken.Audience) > 1 && claims.AuthorizedParty == "") {
		writeError(w, http.StatusBadRequest, "invalid SSO authorized party")
		return
	}
	email := strings.ToLower(strings.TrimSpace(claims.Email))
	parsedEmail, err := mail.ParseAddress(email)
	if err != nil || parsedEmail.Address != email {
		writeError(w, http.StatusForbidden, "SSO provider must supply a verified email address")
		return
	}
	var profile struct {
		Name    string `json:"name"`
		Picture string `json:"picture"`
	}
	if err := idToken.Claims(&profile); err != nil {
		writeError(w, http.StatusBadGateway, "invalid SSO profile")
		return
	}
	profile.Name = strings.TrimSpace(profile.Name)
	profile.Picture = strings.TrimSpace(profile.Picture)
	if profile.Name == "" || profile.Picture == "" {
		var metadata struct {
			UserInfoURL string `json:"userinfo_endpoint"`
		}
		if err := provider.Claims(&metadata); err != nil {
			writeError(w, http.StatusBadGateway, "invalid SSO provider metadata")
			return
		}
		if metadata.UserInfoURL != "" {
			info, err := provider.UserInfo(ctx, oauth2.StaticTokenSource(token))
			if err != nil {
				writeError(w, http.StatusBadGateway, "failed to read SSO profile")
				return
			}
			if info.Subject != idToken.Subject {
				writeError(w, http.StatusBadRequest, "SSO profile subject does not match identity token")
				return
			}
			var extra struct {
				Name    string `json:"name"`
				Picture string `json:"picture"`
			}
			if err := info.Claims(&extra); err != nil {
				writeError(w, http.StatusBadGateway, "invalid SSO profile")
				return
			}
			if profile.Name == "" {
				profile.Name = strings.TrimSpace(extra.Name)
			}
			if profile.Picture == "" {
				profile.Picture = strings.TrimSpace(extra.Picture)
			}
		}
	}
	if profile.Picture != "" {
		picture, err := url.Parse(profile.Picture)
		if err != nil || picture.Host == "" || picture.User != nil || picture.Scheme != "https" {
			writeError(w, http.StatusBadGateway, "invalid SSO avatar URL")
			return
		}
	}
	// The configured issuer verifies email ownership; preserve existing signup gates.
	user, isNew, err := h.findOrCreateUser(ctx, email)
	if err != nil {
		if !writeGoogleLoginActionableError(w, err) {
			writeError(w, http.StatusInternalServerError, "failed to create user")
		}
		return
	}
	name, avatar := user.Name, user.AvatarUrl
	if profile.Name != "" {
		name = profile.Name
	}
	if profile.Picture != "" {
		avatar = pgtype.Text{String: profile.Picture, Valid: true}
	}
	if name != user.Name || avatar != user.AvatarUrl {
		user, err = h.Queries.UpdateUser(ctx, db.UpdateUserParams{ID: user.ID, Name: name, AvatarUrl: avatar})
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to save SSO profile")
			return
		}
	}
	if isNew {
		evt := analytics.Signup(uuidToString(user.ID), user.Email, signupSourceFromRequest(r))
		evt.Properties["auth_method"] = "oidc"
		obsmetrics.RecordEvent(h.Analytics, h.Metrics, evt)
	}
	tokenString, err := h.issueJWT(user)
	if err != nil {
		if !writeGoogleLoginActionableError(w, err) {
			writeError(w, http.StatusInternalServerError, "failed to generate token")
		}
		return
	}
	if err := auth.SetAuthCookies(w, tokenString); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to establish session")
		return
	}
	if h.CFSigner != nil {
		for _, cookie := range h.CFSigner.SignedCookies(time.Now().Add(auth.AuthTokenTTL())) {
			http.SetCookie(w, cookie)
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, LoginResponse{Token: tokenString, User: h.userToResponse(user)})
}
