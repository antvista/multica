package daemon

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/multica-ai/multica/server/pkg/protocol"
	"sort"
	"time"
)

var errRuntimeScanBusy = errors.New("runtime scan already in progress")

// A manual scan discovers installed commands only. Registration, version gates
// and execution remain on their existing scheduled paths; scanning installs nothing.
func (d *Daemon) scanInstalledRuntimes(ctx context.Context) (protocol.RuntimeScanResult, error) {
	var result protocol.RuntimeScanResult
	if err := ctx.Err(); err != nil {
		return result, err
	}
	if !d.runtimeScanMu.TryLock() {
		return result, errRuntimeScanBusy
	}
	defer d.runtimeScanMu.Unlock()
	shellResolveMu.Lock()
	shellResolvedAt = time.Time{}
	shellResolveMu.Unlock()
	found := probeAgentCLIs()
	if err := ctx.Err(); err != nil {
		return result, err
	}
	result.Providers = make([]string, 0, len(found))
	for name := range found {
		result.Providers = append(result.Providers, name)
	}
	sort.Strings(result.Providers)
	result.ScannedAt = time.Now().UTC().Format(time.RFC3339)
	return result, nil
}

func (d *Daemon) handleRuntimeScan(raw json.RawMessage, generation uint64) {
	var request protocol.RuntimeScanRequest
	if json.Unmarshal(raw, &request) != nil || request.RequestID == "" || len(request.RequestID) > 64 || request.RuntimeID == "" {
		return
	}
	d.mu.Lock()
	_, exists := d.runtimeIndex[request.RuntimeID]
	ctx := d.lifecycleCtx
	d.mu.Unlock()
	if !exists || ctx == nil {
		return
	}
	result, err := d.scanInstalledRuntimes(ctx)
	result.RequestID = request.RequestID
	if err != nil {
		result.Error = "unavailable"
		if errors.Is(err, errRuntimeScanBusy) {
			result.Error = "busy"
		}
	}
	body, _ := json.Marshal(result)
	frame, _ := json.Marshal(protocol.Message{Type: protocol.EventDaemonRuntimeScanResult, Payload: body})
	d.wsRPC.mu.Lock()
	if d.wsRPC.generation != generation || d.wsRPC.sendFrame == nil {
		d.wsRPC.mu.Unlock()
		return
	}
	send := d.wsRPC.sendFrame
	d.wsRPC.mu.Unlock()
	_, _ = send(frame)

}
