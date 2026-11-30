package handler

import (
	"context"
	"encoding/json"
	"github.com/multica-ai/multica/server/internal/daemonws"
	"github.com/multica-ai/multica/server/internal/testutil"
	"net/http/httptest"
	"testing"
)

func TestRuntimeScanErrorCodes(t *testing.T) {
	for _, tc := range []struct {
		err    error
		status int
		code   string
	}{
		{daemonws.ErrRuntimeScanUnsupported, 409, "runtime_scan_unsupported"},
		{daemonws.ErrRuntimeScanBusy, 409, "runtime_scan_busy"},
		{daemonws.ErrRuntimeScanUnavailable, 503, "runtime_scan_unavailable"},
		{context.DeadlineExceeded, 504, "runtime_scan_timeout"},
	} {
		w := httptest.NewRecorder()
		writeRuntimeScanError(w, tc.err)
		if w.Code != tc.status {
			t.Fatalf("status=%d", w.Code)
		}
		var response struct {
			Code string `json:"code"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &response); err != nil || response.Code != tc.code {
			t.Fatalf("response=%s", w.Body.String())
		}
	}
}

func TestRuntimeScanOwnerOnlyAndOfflineFailsClosed(t *testing.T) {
	id, owner, member := runtimeVisibilityFixture(t)
	for _, user := range []string{testUserID, member} {
		req := withURLParam(newRequest("POST", "/api/runtimes/"+id+"/scan", nil), "runtimeId", id)
		req.Header.Set("X-User-ID", user)
		testutil.Call(t, testHandler.ScanRuntime, req).Want(403)
	}
	req := withURLParam(newRequest("POST", "/api/runtimes/"+id+"/scan", nil), "runtimeId", id)
	req.Header.Set("X-User-ID", owner)
	testutil.Call(t, testHandler.ScanRuntime, req).Want(409)
	dbfx.Exec(t, "UPDATE agent_runtime SET runtime_mode='local' WHERE id=$1", id)
	testutil.Call(t, testHandler.ScanRuntime, req).Want(503)
	req.Header.Set("X-Workspace-ID", "55555555-5555-4555-8555-555555555555")
	testutil.Call(t, testHandler.ScanRuntime, req).Want(404)
}
