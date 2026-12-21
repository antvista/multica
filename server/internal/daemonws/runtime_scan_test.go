package daemonws

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/gorilla/websocket"
	"github.com/multica-ai/multica/server/pkg/protocol"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestRuntimeScanRequiresResponseFromSelectedOwnerConnection(t *testing.T) {
	h := NewHub()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h.HandleWebSocket(w, r, ClientIdentity{UserID: r.URL.Query().Get("user"), RuntimeIDs: []string{"rt"}, Capabilities: "runtime-scan-v1"})
	}))
	defer srv.Close()
	conn, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http")+"?user=owner", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	deadline := time.Now().Add(time.Second)
	for h.RuntimeConnectionCount("rt") == 0 {
		if time.Now().After(deadline) {
			t.Fatal("missing connection")
		}
		time.Sleep(time.Millisecond)
	}
	if _, err := h.RequestRuntimeScan(context.Background(), "rt", "other"); !errors.Is(err, ErrRuntimeScanUnavailable) {
		t.Fatalf("nonowner got %v", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	done := make(chan error, 1)
	go func() {
		r, e := h.RequestRuntimeScan(ctx, "rt", "owner")
		if e == nil && (len(r.Providers) != 1 || r.Providers[0] != "codex") {
			e = errors.New("incorrect scan result")
		}
		done <- e
	}()
	conn.SetReadDeadline(time.Now().Add(time.Second))
	var frame protocol.Message
	if err := conn.ReadJSON(&frame); err != nil {
		t.Fatal(err)
	}
	if frame.Type != protocol.EventDaemonRuntimeScan {
		t.Fatalf("type=%s", frame.Type)
	}
	var req protocol.RuntimeScanRequest
	if err := json.Unmarshal(frame.Payload, &req); err != nil {
		t.Fatal(err)
	}
	if req.RuntimeID != "rt" || req.RequestID == "" {
		t.Fatal("request scope missing")
	}
	if _, err := h.RequestRuntimeScan(ctx, "rt", "owner"); !errors.Is(err, ErrRuntimeScanBusy) {
		t.Fatalf("duplicate scan=%v", err)
	}
	body, _ := json.Marshal(protocol.RuntimeScanResult{RequestID: req.RequestID, Providers: []string{"codex"}, ScannedAt: time.Now().UTC().Format(time.RFC3339)})
	if err := conn.WriteJSON(protocol.Message{Type: protocol.EventDaemonRuntimeScanResult, Payload: body}); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}

func TestRuntimeScanOldDaemonAndCancellation(t *testing.T) {
	h := NewHub()
	if _, err := h.RequestRuntimeScan(context.Background(), "missing", "owner"); !errors.Is(err, ErrRuntimeScanUnavailable) {
		t.Fatal(err)
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h.HandleWebSocket(w, r, ClientIdentity{UserID: "owner", RuntimeIDs: []string{"old"}})
	}))
	defer srv.Close()
	c, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http"), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	deadline := time.Now().Add(time.Second)
	for h.RuntimeConnectionCount("old") == 0 {
		if time.Now().After(deadline) {
			t.Fatal("missing connection")
		}
		time.Sleep(time.Millisecond)
	}
	if _, err := h.RequestRuntimeScan(context.Background(), "old", "owner"); !errors.Is(err, ErrRuntimeScanUnsupported) {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := h.RequestRuntimeScan(ctx, "old", "owner"); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
}

func TestRuntimeScanIgnoresUnrelatedAndMalformedResults(t *testing.T) {
	h := NewHub()
	selected := &client{identity: ClientIdentity{UserID: "owner"}}
	other := &client{identity: ClientIdentity{UserID: "owner"}}
	pending := &runtimeScanPending{client: selected, result: make(chan protocol.RuntimeScanResult, 1)}
	h.scans = map[string]*runtimeScanPending{"request": pending}
	valid := protocol.RuntimeScanResult{RequestID: "request", Providers: []string{"codex"}, ScannedAt: time.Now().UTC().Format(time.RFC3339)}
	for _, tc := range []struct {
		name       string
		connection *client
		result     protocol.RuntimeScanResult
	}{
		{"other connection of same owner", other, valid},
		{"unknown request", selected, protocol.RuntimeScanResult{RequestID: "old-request", Providers: valid.Providers, ScannedAt: valid.ScannedAt}},
		{"invalid completion time", selected, protocol.RuntimeScanResult{RequestID: "request", Providers: valid.Providers, ScannedAt: "invalid"}},
		{"blank provider", selected, protocol.RuntimeScanResult{RequestID: "request", Providers: []string{" "}, ScannedAt: valid.ScannedAt}},
		{"oversized result", selected, protocol.RuntimeScanResult{RequestID: "request", Providers: make([]string, 129), ScannedAt: valid.ScannedAt}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			body, err := json.Marshal(tc.result)
			if err != nil {
				t.Fatal(err)
			}
			h.deliverRuntimeScan(tc.connection, body)
			select {
			case result := <-pending.result:
				t.Fatalf("accepted unrelated result: %+v", result)
			default:
			}
		})
	}
	body, err := json.Marshal(valid)
	if err != nil {
		t.Fatal(err)
	}
	h.deliverRuntimeScan(selected, body)
	select {
	case result := <-pending.result:
		if result.RequestID != valid.RequestID || len(result.Providers) != 1 {
			t.Fatalf("result=%+v", result)
		}
	default:
		t.Fatal("valid selected-connection result not delivered")
	}
	delete(h.scans, "request")
	h.deliverRuntimeScan(selected, body)
	select {
	case <-pending.result:
		t.Fatal("late response delivered after cleanup")
	default:
	}
}

func TestRuntimeScanInFlightCancellationTimeoutAndDisconnectCleanPending(t *testing.T) {
	for _, scenario := range []string{"cancel", "timeout", "disconnect"} {
		t.Run(scenario, func(t *testing.T) {
			h := NewHub()
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				h.HandleWebSocket(w, r, ClientIdentity{UserID: "owner", RuntimeIDs: []string{"rt"}, Capabilities: protocol.DaemonCapabilityRuntimeScanV1})
			}))
			defer srv.Close()
			conn, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http"), nil)
			if err != nil {
				t.Fatal(err)
			}
			defer conn.Close()
			deadline := time.Now().Add(time.Second)
			for h.RuntimeConnectionCount("rt") == 0 {
				if time.Now().After(deadline) {
					t.Fatal("missing connection")
				}
				time.Sleep(time.Millisecond)
			}
			ctx, cancel := context.WithTimeout(context.Background(), time.Second)
			defer cancel()
			done := make(chan error, 1)
			go func() { _, err := h.RequestRuntimeScan(ctx, "rt", "owner"); done <- err }()
			if err := conn.SetReadDeadline(time.Now().Add(time.Second)); err != nil {
				t.Fatal(err)
			}
			var frame protocol.Message
			if err := conn.ReadJSON(&frame); err != nil {
				t.Fatal(err)
			}
			if frame.Type != protocol.EventDaemonRuntimeScan {
				t.Fatalf("frame=%s", frame.Type)
			}
			want := context.DeadlineExceeded
			if scenario == "cancel" {
				cancel()
				want = context.Canceled
			}
			if scenario == "disconnect" {
				_ = conn.Close()
				want = ErrRuntimeScanUnavailable
			}
			select {
			case err := <-done:
				if !errors.Is(err, want) {
					t.Fatalf("got %v, want %v", err, want)
				}
			case <-time.After(2 * time.Second):
				t.Fatal("scan waiter did not finish")
			}
			h.scanMu.Lock()
			remaining := len(h.scans)
			h.scanMu.Unlock()
			if remaining != 0 {
				t.Fatalf("leaked %d pending scans", remaining)
			}
		})
	}
}
