package daemon

import (
	"context"
	"encoding/json"
	"errors"
	"testing"

	"github.com/multica-ai/multica/server/pkg/protocol"
)

func TestScanInstalledRuntimesUsesFreshDiscoveryWithoutRunningTasks(t *testing.T) {
	stubAgentProbe(t, map[string]AgentEntry{"codex": {Path: "/fake/codex"}, "claude": {Path: "/fake/claude"}})
	d := &Daemon{cfg: Config{Agents: map[string]AgentEntry{"old": {Path: "/fake/old"}}}}
	result, err := d.scanInstalledRuntimes(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Providers) != 2 || result.Providers[0] != "claude" || result.Providers[1] != "codex" {
		t.Fatalf("providers=%v", result.Providers)
	}
	if result.ScannedAt == "" {
		t.Fatal("scan completion time missing")
	}
	if len(d.cfg.Agents) != 1 || d.cfg.Agents["old"].Path != "/fake/old" {
		t.Fatal("scan mutated execution configuration")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := d.scanInstalledRuntimes(ctx); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	d.runtimeScanMu.Lock()
	if _, err := d.scanInstalledRuntimes(context.Background()); !errors.Is(err, errRuntimeScanBusy) {
		t.Fatal(err)
	}
	d.runtimeScanMu.Unlock()
}

func TestRuntimeScanControlFrameReturnsResultOnlyOnCurrentConnection(t *testing.T) {
	stubAgentProbe(t, map[string]AgentEntry{"codex": {Path: "/fake/codex"}})
	d := &Daemon{
		cfg:          Config{Agents: map[string]AgentEntry{"old": {Path: "/fake/old"}}},
		runtimeIndex: map[string]Runtime{"rt": {ID: "rt"}},
		lifecycleCtx: context.Background(),
		wsRPC:        newWSRPCClient(0),
	}
	var frames [][]byte
	generation := d.wsRPC.attach(func(body []byte) (*wsOutbound, error) {
		frames = append(frames, body)
		return &wsOutbound{}, nil
	})
	request := protocol.RuntimeScanRequest{RequestID: "request", RuntimeID: "rt"}
	body, err := json.Marshal(request)
	if err != nil {
		t.Fatal(err)
	}
	d.handleRuntimeScan(body, generation)
	if len(frames) != 1 {
		t.Fatalf("frames=%d", len(frames))
	}
	var frame protocol.Message
	if err := json.Unmarshal(frames[0], &frame); err != nil {
		t.Fatal(err)
	}
	if frame.Type != protocol.EventDaemonRuntimeScanResult {
		t.Fatalf("frame type=%s", frame.Type)
	}
	var result protocol.RuntimeScanResult
	if err := json.Unmarshal(frame.Payload, &result); err != nil {
		t.Fatal(err)
	}
	if result.RequestID != request.RequestID || len(result.Providers) != 1 || result.Providers[0] != "codex" || result.Error != "" || result.ScannedAt == "" {
		t.Fatalf("result=%+v", result)
	}
	request.RuntimeID = "unknown"
	unknown, err := json.Marshal(request)
	if err != nil {
		t.Fatal(err)
	}
	d.handleRuntimeScan(unknown, generation)
	if len(frames) != 1 {
		t.Fatal("unknown runtime produced a response")
	}
	d.wsRPC.attach(func(body []byte) (*wsOutbound, error) {
		t.Fatal("old connection scan replied on a replacement connection")
		return nil, nil
	})
	d.handleRuntimeScan(body, generation)
	if len(frames) != 1 {
		t.Fatal("stale scan produced another response")
	}
	if len(d.cfg.Agents) != 1 || d.cfg.Agents["old"].Path != "/fake/old" {
		t.Fatal("control scan changed execution configuration")
	}
}
