package handler

import (
	"context"
	"errors"
	"github.com/go-chi/chi/v5"
	"github.com/multica-ai/multica/server/internal/daemonws"
	obsmetrics "github.com/multica-ai/multica/server/internal/metrics"
	"net/http"
)

func (h *Handler) ScanRuntime(w http.ResponseWriter, r *http.Request) {
	if isMachineCredentialActor(r) {
		writeError(w, 403, "manual scanning requires a human owner")
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "runtimeId"), "runtime_id")
	if !ok {
		return
	}
	rt, err := h.getAgentRuntime(r.Context(), obsmetrics.RuntimeLookupSourceRuntimeAPI, id)
	if err != nil {
		writeError(w, 404, "runtime not found")
		return
	}
	if h.resolveWorkspaceID(r) != uuidToString(rt.WorkspaceID) {
		writeError(w, 404, "runtime not found")
		return
	}
	member, ok := h.requireWorkspaceMember(w, r, uuidToString(rt.WorkspaceID), "runtime not found")
	if !ok {
		return
	}
	if !canSetRuntimeVisibility(member, rt) {
		writeError(w, 403, "only the runtime owner can scan this machine")
		return
	}
	if rt.RuntimeMode != "local" || rt.Provider == "qoder_cloud" {
		writeError(w, 409, "this runtime does not support machine scanning")
		return
	}
	result, err := h.DaemonHub.RequestRuntimeScan(r.Context(), uuidToString(rt.ID), uuidToString(member.UserID))
	if err != nil {
		writeRuntimeScanError(w, err)
		return
	}
	writeJSON(w, 200, result)
}

func writeRuntimeScanError(w http.ResponseWriter, err error) {
	status, code, message := 503, "runtime_scan_unavailable", "No authenticated daemon control connection on this API node. Reconnect the machine or check the target API node."
	switch {
	case errors.Is(err, daemonws.ErrRuntimeScanUnsupported):
		status, code, message = 409, "runtime_scan_unsupported", "The connected daemon does not support scanning. Upgrade and restart that daemon."
	case errors.Is(err, daemonws.ErrRuntimeScanBusy):
		status, code, message = 409, "runtime_scan_busy", "A scan is already running on this machine. Wait before retrying."
	case errors.Is(err, context.DeadlineExceeded):
		status, code, message = 504, "runtime_scan_timeout", "The daemon did not finish scanning within the allowed time."
	}
	writeJSON(w, status, map[string]string{"error": message, "code": code})
}
