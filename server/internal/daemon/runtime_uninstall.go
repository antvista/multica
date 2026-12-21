package daemon

import (
	"context"
	"os"
	"path/filepath"
)

// Only a fresh discovery miss AND a vanished pinned path establish removal.
// Existing demotion barriers defer while a claim or task is active; history is retained.
func (d *Daemon) reconcileRemovedExecutables(ctx context.Context, found []string) {
	if ctx.Err() != nil {
		return
	}
	installed := make(map[string]bool, len(found))
	for _, name := range found {
		installed[name] = true
	}
	current := d.agents()
	causes := map[string]runtimeVerdict{}
	d.mu.Lock()
	for _, rt := range d.runtimeIndex {
		if rt.ProfileID != "" || rt.Provider == "" || installed[rt.Provider] {
			continue
		}
		entry, known := current[rt.Provider]
		if !known || !filepath.IsAbs(entry.Path) {
			continue
		}
		if _, err := os.Stat(entry.Path); !os.IsNotExist(err) {
			continue
		}
		reason := "The runtime command is no longer installed on this machine. Reinstall it or choose another runtime."
		causes[rt.Provider] = runtimeVerdict{reason: reason, offline: &RuntimeOfflineReason{Code: RuntimeOfflineCodeNotExecutable, Detail: reason}}
	}
	d.mu.Unlock()
	if len(causes) > 0 {
		d.demoteUnusableRuntimes(ctx, causes)
		d.mu.Lock()
		remaining := map[string]bool{}
		for _, rt := range d.runtimeIndex {
			if rt.ProfileID == "" {
				remaining[rt.Provider] = true
			}
		}
		available := d.agents()
		next := make(map[string]AgentEntry, len(available))
		for name, entry := range available {
			if _, removed := causes[name]; removed && !remaining[name] {
				if _, err := os.Stat(entry.Path); os.IsNotExist(err) {
					continue
				}
			}
			next[name] = entry
		}
		d.agentsAvailable.Store(&next)
		d.mu.Unlock()
	}
}
