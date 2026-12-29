package handler

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/multica-ai/multica/server/internal/integrations/vcs"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

func (h *Handler) requireVCSReady(w http.ResponseWriter) bool {
	if !h.isVCSAvailable() {
		writeError(w, http.StatusNotFound, "vcs integration is not available on this deployment")
		return false
	}
	if !h.isVCSConfigured() {
		writeFeatureDisabled(w, "vcs_not_configured", "vcs integration not configured (MULTICA_VCS_SECRET_KEY unset)")
		return false
	}
	return true
}

func (h *Handler) requireVCSHumanManager(w http.ResponseWriter, r *http.Request, workspaceID string) bool {
	if isMachineCredentialActor(r) {
		writeError(w, http.StatusForbidden, "this endpoint is only available to human actors")
		return false
	}
	_, ok := h.requireWorkspaceRole(w, r, workspaceID, "workspace not found", "owner", "admin")
	return ok
}

func (h *Handler) loadManagedVCSConnection(w http.ResponseWriter, r *http.Request) (db.VcsConnection, bool) {
	if !h.requireVCSReady(w) {
		return db.VcsConnection{}, false
	}
	ws, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "workspace id")
	if !ok {
		return db.VcsConnection{}, false
	}
	if !h.requireVCSHumanManager(w, r, uuidToString(ws)) {
		return db.VcsConnection{}, false
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "connectionId"), "connection id")
	if !ok {
		return db.VcsConnection{}, false
	}
	conn, err := h.Queries.GetVCSConnectionByID(r.Context(), id)
	if err != nil || conn.WorkspaceID != ws {
		writeError(w, http.StatusNotFound, "vcs connection not found")
		return db.VcsConnection{}, false
	}
	return conn, true
}

func writeVCSValidationError(w http.ResponseWriter, err error) {
	if errors.Is(err, vcs.ErrUnauthorized) {
		writeError(w, http.StatusBadRequest, "the provider rejected the access token")
	} else {
		writeError(w, http.StatusBadGateway, vcsValidationFailureMessage(err))
	}
}

func (h *Handler) CheckVCSConnection(w http.ResponseWriter, r *http.Request) {
	conn, ok := h.loadManagedVCSConnection(w, r)
	if !ok {
		return
	}
	provider, ok := vcs.For(conn.Provider)
	if !ok {
		writeError(w, http.StatusBadRequest, "unsupported provider")
		return
	}
	token, err := h.openVCSSecret(conn.AccessTokenEncrypted)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to decrypt token")
		return
	}
	if _, err := provider.ValidateToken(r.Context(), conn.InstanceUrl, token); err != nil {
		writeVCSValidationError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"connection": h.vcsConnectionToResponse(conn), "valid": true})
}

func (h *Handler) UpdateVCSConnection(w http.ResponseWriter, r *http.Request) {
	conn, ok := h.loadManagedVCSConnection(w, r)
	if !ok {
		return
	}
	var req struct {
		AccessToken string `json:"access_token"`
	}
	if json.NewDecoder(r.Body).Decode(&req) != nil || strings.TrimSpace(req.AccessToken) == "" {
		writeError(w, http.StatusBadRequest, "access_token is required")
		return
	}
	token := strings.TrimSpace(req.AccessToken)
	provider, ok := vcs.For(conn.Provider)
	if !ok {
		writeError(w, http.StatusBadRequest, "unsupported provider")
		return
	}
	account, err := provider.ValidateToken(r.Context(), conn.InstanceUrl, token)
	if err != nil {
		writeVCSValidationError(w, err)
		return
	}
	enc, err := h.sealVCSSecret(token)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to encrypt token")
		return
	}
	userID, _ := requireUserID(w, r)
	updated, err := h.Queries.UpdateVCSConnectionToken(r.Context(), db.UpdateVCSConnectionTokenParams{
		ID: conn.ID, WorkspaceID: conn.WorkspaceID, AccessTokenEncrypted: enc, AccountLogin: account.Login, ConnectedByID: parseUUID(userID),
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save connection")
		return
	}
	h.publish(protocol.EventVCSConnectionCreated, uuidToString(conn.WorkspaceID), "system", "", map[string]any{"id": uuidToString(conn.ID)})
	writeJSON(w, http.StatusOK, h.vcsConnectionToResponse(updated))
}
