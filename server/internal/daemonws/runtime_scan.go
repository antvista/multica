package daemonws

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/pkg/protocol"
	"strings"
	"time"
)

var (
	ErrRuntimeScanUnavailable = errors.New("daemon control connection unavailable on this API node")
	ErrRuntimeScanUnsupported = errors.New("daemon does not support manual scanning; upgrade its CLI")
	ErrRuntimeScanBusy        = errors.New("daemon scan already in progress")
)

type runtimeScanPending struct {
	client *client
	result chan protocol.RuntimeScanResult
}

// RequestRuntimeScan never treats a published hint or the stored online flag as
// completion. Only the selected authenticated connection can answer its request.
func (h *Hub) RequestRuntimeScan(ctx context.Context, runtimeID, ownerID string) (protocol.RuntimeScanResult, error) {
	var empty protocol.RuntimeScanResult
	if err := ctx.Err(); err != nil {
		return empty, err
	}
	if h == nil || runtimeID == "" || ownerID == "" {
		return empty, ErrRuntimeScanUnavailable
	}
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	h.mu.RLock()
	var selected *client
	var owned bool
	for c := range h.byRuntime[runtimeID] {
		if c.identity.UserID != ownerID && c.identity.DaemonTokenOwnerID != ownerID {
			continue
		}
		owned = true
		for _, capability := range strings.Split(c.identity.Capabilities, ",") {
			if strings.TrimSpace(capability) == protocol.DaemonCapabilityRuntimeScanV1 {
				selected = c
				break
			}
		}
		if selected != nil {
			break
		}
	}
	if selected == nil {
		h.mu.RUnlock()
		if owned {
			return empty, ErrRuntimeScanUnsupported
		}
		return empty, ErrRuntimeScanUnavailable
	}
	h.scanMu.Lock()
	for _, pending := range h.scans {
		if pending.client == selected {
			h.scanMu.Unlock()
			h.mu.RUnlock()
			return empty, ErrRuntimeScanBusy
		}
	}
	if h.scans == nil {
		h.scans = make(map[string]*runtimeScanPending)
	}
	id := uuid.NewString()
	pending := &runtimeScanPending{client: selected, result: make(chan protocol.RuntimeScanResult, 1)}
	h.scans[id] = pending
	h.scanMu.Unlock()
	body, _ := json.Marshal(protocol.RuntimeScanRequest{RequestID: id, RuntimeID: runtimeID})
	frame, _ := json.Marshal(protocol.Message{Type: protocol.EventDaemonRuntimeScan, Payload: body})
	sent := false
	select {
	case selected.send <- frame:
		sent = true
	default:
	}
	h.mu.RUnlock()
	defer func() { h.scanMu.Lock(); delete(h.scans, id); h.scanMu.Unlock() }()
	if !sent {
		return empty, ErrRuntimeScanUnavailable
	}
	select {
	case <-ctx.Done():
		return empty, ctx.Err()
	case <-selected.ctx.Done():
		return empty, ErrRuntimeScanUnavailable
	case result := <-pending.result:
		if result.Error != "" {
			if result.Error == "busy" {
				return empty, ErrRuntimeScanBusy
			}
			return empty, ErrRuntimeScanUnavailable
		}
		return result, nil
	}
}

func (h *Hub) deliverRuntimeScan(c *client, raw json.RawMessage) {
	var result protocol.RuntimeScanResult
	if json.Unmarshal(raw, &result) != nil || result.RequestID == "" || len(result.Providers) > 128 {
		return
	}
	if result.Error == "" {
		if _, err := time.Parse(time.RFC3339, result.ScannedAt); err != nil {
			return
		}
	}
	for _, provider := range result.Providers {
		if len(provider) > 64 || strings.TrimSpace(provider) == "" {
			return
		}
	}
	h.scanMu.Lock()
	defer h.scanMu.Unlock()
	pending := h.scans[result.RequestID]
	if pending == nil || pending.client != c {
		return
	}
	select {
	case pending.result <- result:
	default:
	}
}
