package daemon

import (
	"context"
	"encoding/json"
	"github.com/multica-ai/multica/server/pkg/protocol"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestAvailabilityRefreshCannotRestoreConcurrentRemovedProvider(t *testing.T) {
	fx := newBatchFixture(t)
	d := fx.daemon
	d.cfg.Agents = map[string]AgentEntry{"openclaw": {Path: "/removed/openclaw"}, "codex": {Path: "/fake/codex"}}
	entered, release, done := make(chan struct{}), make(chan struct{}), make(chan struct{})
	original := probeAgentCLIs
	t.Cleanup(func() { probeAgentCLIs = original })
	probeAgentCLIs = func() map[string]AgentEntry {
		close(entered)
		<-release
		return map[string]AgentEntry{"codex": {Path: "/fake/codex"}, "claude": {Path: "/fake/claude"}}
	}
	go func() { d.refreshAgentAvailability(); close(done) }()
	<-entered
	d.mu.Lock()
	next := map[string]AgentEntry{"codex": {Path: "/fake/codex"}}
	d.agentsAvailable.Store(&next)
	d.mu.Unlock()
	close(release)
	<-done
	if _, ok := d.agents()["openclaw"]; ok {
		t.Fatal("refresh resurrected a concurrently removed provider")
	}
	if _, ok := d.agents()["claude"]; !ok {
		t.Fatal("newly discovered provider was lost")
	}
}

func TestScanIsDiscoveryOnlyEvenWhenAnExecutableWasRemoved(t *testing.T) {
	fx := newBatchFixture(t)
	d := fx.daemon
	path := filepath.Join(t.TempDir(), "openclaw")
	if err := os.WriteFile(path, []byte("#!/bin/sh\nexit 0\n"), 0700); err != nil {
		t.Fatal(err)
	}
	d.cfg.Agents = map[string]AgentEntry{"codex": {Path: "/fake/codex"}, "openclaw": {Path: path}}
	fx.setWorkspaces(WorkspaceInfo{ID: "ws-1", Name: "one"})
	setProbe := stubAgentProbe(t, d.cfg.Agents)
	if err := d.syncWorkspacesFromAPI(context.Background(), false); err != nil {
		t.Fatal(err)
	}
	setProbe(map[string]AgentEntry{"codex": {Path: "/fake/codex"}})
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	var id string
	for rid, rt := range d.runtimeIndex {
		if rt.Provider == "codex" {
			id = rid
		}
	}
	d.lifecycleCtx = context.Background()
	d.wsRPC = newWSRPCClient(0)
	sent := false
	generation := d.wsRPC.attach(func(frame []byte) (*wsOutbound, error) {
		if fx.deregisteredCount() != 0 {
			t.Fatal("removal can reconnect the socket before the result is written")
		}
		var message protocol.Message
		if err := json.Unmarshal(frame, &message); err != nil || message.Type != protocol.EventDaemonRuntimeScanResult {
			t.Fatalf("invalid scan frame: %s", frame)
		}
		sent = true
		return &wsOutbound{}, nil
	})
	body, _ := json.Marshal(protocol.RuntimeScanRequest{RuntimeID: id, RequestID: "scan"})
	d.handleRuntimeScan(body, generation)
	if !sent || fx.deregisteredCount() != 0 {
		t.Fatal("discovery-only scan changed registration after responding")
	}
}

func TestRemovedExecutableGoesOfflineButBusyTasksAndPresentPathsArePreserved(t *testing.T) {
	fx := newBatchFixture(t)
	d := fx.daemon
	path := filepath.Join(t.TempDir(), "openclaw")
	if err := os.WriteFile(path, []byte("#!/bin/sh\nexit 0\n"), 0700); err != nil {
		t.Fatal(err)
	}
	d.cfg.Agents = map[string]AgentEntry{"codex": {Path: "/fake/codex"}, "openclaw": {Path: path}}
	fx.setWorkspaces(WorkspaceInfo{ID: "ws-1", Name: "one"})
	setProbe := stubAgentProbe(t, d.cfg.Agents)
	if err := d.syncWorkspacesFromAPI(context.Background(), false); err != nil {
		t.Fatal(err)
	}
	setProbe(map[string]AgentEntry{"codex": {Path: "/fake/codex"}})
	d.reconcileRemovedExecutables(context.Background(), []string{"codex"})
	if fx.deregisteredCount() != 0 {
		t.Fatal("a transient PATH miss took an installed binary offline")
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	d.activeTasks.Add(1)
	d.reconcileRemovedExecutables(context.Background(), []string{"codex"})
	if fx.deregisteredCount() != 0 {
		t.Fatal("demotion interrupted active tasks")
	}
	d.activeTasks.Add(-1)
	var backoff time.Duration
	var nextRetry time.Time
	d.convergeAgentRuntimes(context.Background(), &backoff, &nextRetry, time.Now(), false)
	if fx.deregisteredCount() != 1 {
		t.Fatalf("uninstalled binary still advertised online, deregistered=%d", fx.deregisteredCount())
	}
	ids := fx.deregisteredIDs()
	reason, ok := fx.runtimeOfflineReason(ids[0])
	if !ok || reason.Code != "not_executable" {
		t.Fatalf("missing offline explanation: %+v", reason)
	}
	if got := registeredProviders(t, d, "ws-1"); len(got) != 1 || got[0] != "codex" {
		t.Fatalf("healthy runtimes changed: %v", got)
	}
}
