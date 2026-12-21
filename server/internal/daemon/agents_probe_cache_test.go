package daemon

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestDiscoveryCacheDoesNotResurrectRemovedExecutable(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PATH", dir)
	path := filepath.Join(dir, "openclaw")
	if err := os.WriteFile(path, []byte("#!/bin/sh\nexit 0\n"), 0700); err != nil {
		t.Fatal(err)
	}
	shellResolveMu.Lock()
	before, key, at := shellResolveCache, shellResolveKey, shellResolvedAt
	shellResolveCache = map[string]string{"openclaw": path}
	shellResolveKey = shellResolveEnvKey()
	shellResolvedAt = time.Now()
	shellResolveMu.Unlock()
	t.Cleanup(func() {
		shellResolveMu.Lock()
		shellResolveCache, shellResolveKey, shellResolvedAt = before, key, at
		shellResolveMu.Unlock()
	})
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if _, found := probeAgentCLIs()["openclaw"]; found {
		t.Fatal("cache resurrected an uninstalled executable")
	}
}
