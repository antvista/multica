package daemon

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/daemon/execenv"
)

func TestGCDeletedFailedTaskReclaimsEnvironment(t *testing.T) {
	const workspaceID = "a05b0e10-ee7a-4603-a72d-a548b2390cb2"
	var deleted atomic.Bool
	d := newGCTestDaemon(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/daemon/workspaces/"+workspaceID+"/issues/gc-check" {
			_ = json.NewEncoder(w).Encode(issueGCBatchResponse{Issues: []IssueGCCheckResult{{
				ID: "issue", Found: !deleted.Load(), Deleted: deleted.Load(), Status: "open", UpdatedAt: time.Now(),
			}}})
			return
		}
		_, _ = w.Write([]byte(`{"status":"running"}`))
	}))
	d.cfg.GCRepoMaintenanceEnabled = false
	d.runtimeIndex = map[string]Runtime{"runtime": {ID: "runtime", Provider: "claude"}}
	d.cancelPollInterval = time.Hour
	task := Task{ID: "01a2a85d-4407-7f07-be29-4d97773975a4", WorkspaceID: workspaceID, IssueID: "issue", RuntimeID: "runtime"}
	var root string
	d.runner = taskRunnerFunc(func(_ context.Context, task Task, _ string, _ int, _ *slog.Logger) (TaskResult, error) {
		var err error
		root, err = execenv.ResolveRootDir(taskRootDirParams(d.cfg.WorkspacesRoot, task))
		if err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(filepath.Join(root, "workdir"), 0o755); err != nil {
			t.Fatal(err)
		}
		owner, err := json.Marshal(execenv.EnvRootOwner{WorkspaceID: task.WorkspaceID, TaskID: task.ID})
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(root, ".task_owner"), owner, 0o644); err != nil {
			t.Fatal(err)
		}
		return TaskResult{EnvRoot: root}, errors.New("test runner failure")
	})
	d.handleTask(context.Background(), task, 0)
	meta, err := execenv.ReadGCMeta(root)
	if err != nil || meta == nil || !meta.CompletedAt.IsZero() {
		t.Fatalf("failed run must keep identity without completion: meta=%+v error=%v", meta, err)
	}
	d.runGC(context.Background())
	if _, err := os.Stat(root); err != nil {
		t.Fatalf("failed run was removed before issue deletion: %v", err)
	}
	deleted.Store(true)
	d.runGC(context.Background())
	if _, err := os.Stat(root); !os.IsNotExist(err) {
		t.Fatalf("deleted failed run directory survived: %v", err)
	}
}

func TestGCDeletedIssueReclaimsOwnedEnvironment(t *testing.T) {
	const workspaceID = "a05b0e10-ee7a-4603-a72d-a548b2390cb2"
	for _, tc := range []struct {
		name           string
		result         IssueGCCheckResult
		responseStatus int
		localDirectory bool
		active         bool
		wantRemoved    bool
	}{
		{name: "deleted", result: IssueGCCheckResult{Deleted: true}, wantRemoved: true},
		{name: "deleted local directory", result: IssueGCCheckResult{Deleted: true}, localDirectory: true, wantRemoved: true},
		{name: "active deleted", result: IssueGCCheckResult{Deleted: true}, active: true},
		{name: "old server missing result", result: IssueGCCheckResult{}},
		{name: "completed but not deleted", result: IssueGCCheckResult{Found: true, Status: "done", UpdatedAt: time.Now()}},
		{name: "failed but not deleted", result: IssueGCCheckResult{Found: true, Status: "failed", UpdatedAt: time.Now()}},
		{name: "contradictory result", result: IssueGCCheckResult{Found: true, Deleted: true, Status: "open", UpdatedAt: time.Now()}},
		{name: "workspace access denied", responseStatus: http.StatusNotFound},
		{name: "server failure", responseStatus: http.StatusInternalServerError},
	} {
		t.Run(tc.name, func(t *testing.T) {
			result := tc.result
			result.ID = "deleted-issue"
			d := newGCTestDaemon(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if tc.responseStatus != 0 {
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(tc.responseStatus)
					return
				}
				if r.URL.Path != "/api/daemon/workspaces/"+workspaceID+"/issues/gc-check" {
					t.Errorf("unexpected request: %s", r.URL.Path)
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				_ = json.NewEncoder(w).Encode(issueGCBatchResponse{Issues: []IssueGCCheckResult{result}})
			}))
			d.cfg.GCRepoMaintenanceEnabled = false
			meta := &execenv.GCMeta{Kind: execenv.GCKindIssue, IssueID: result.ID, WorkspaceID: workspaceID, LocalDirectory: tc.localDirectory}
			taskDir := createTaskDir(t, d.cfg.WorkspacesRoot, workspaceID, "task-abcd", meta)
			if err := os.MkdirAll(filepath.Join(taskDir, "workdir", "node_modules"), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(taskDir, "workdir", "node_modules", "cache"), []byte("cache"), 0o644); err != nil {
				t.Fatal(err)
			}
			userDir := t.TempDir()
			userFile := filepath.Join(userDir, "source.txt")
			if err := os.WriteFile(userFile, []byte("user data"), 0o644); err != nil {
				t.Fatal(err)
			}
			if tc.localDirectory {
				if err := os.Symlink(userDir, filepath.Join(taskDir, "user-workdir")); err != nil {
					t.Skipf("symlink unavailable: %v", err)
				}
			}
			if tc.active {
				d.markActiveEnvRoot(taskDir)
			}
			d.runGC(context.Background())
			_, err := os.Stat(taskDir)
			if removed := os.IsNotExist(err); removed != tc.wantRemoved {
				t.Fatalf("environment removed=%v, want %v (stat=%v)", removed, tc.wantRemoved, err)
			}
			if content, err := os.ReadFile(userFile); err != nil || string(content) != "user data" {
				t.Fatalf("external user directory changed: content=%q error=%v", content, err)
			}
			if tc.active {
				d.unmarkActiveEnvRoot(taskDir)
				select {
				case <-d.gcWakeups:
				default:
					t.Fatal("active environment release did not wake GC")
				}
				d.runGC(context.Background())
				if _, err := os.Stat(taskDir); !os.IsNotExist(err) {
					t.Fatalf("deleted environment survived after execution stopped: %v", err)
				}
			}
		})
	}
}

func TestGCDeletedIssueRejectsUnownedEnvironment(t *testing.T) {
	const workspaceID = "a05b0e10-ee7a-4603-a72d-a548b2390cb2"
	d := newGCTestDaemon(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(issueGCBatchResponse{Issues: []IssueGCCheckResult{{ID: "issue", Deleted: true}}})
	}))
	d.cfg.GCRepoMaintenanceEnabled = false
	taskDir := createTaskDir(t, d.cfg.WorkspacesRoot, workspaceID, "task-abcd", &execenv.GCMeta{
		Kind: execenv.GCKindIssue, IssueID: "issue", WorkspaceID: workspaceID,
	})
	if err := os.Remove(filepath.Join(taskDir, ".task_owner")); err != nil {
		t.Fatal(err)
	}
	d.runGC(context.Background())
	if _, err := os.Stat(taskDir); err != nil {
		t.Fatalf("unowned environment was removed: %v", err)
	}
}

func TestGCDeletedIssueRejectsMismatchedWorkspace(t *testing.T) {
	const workspaceID = "a05b0e10-ee7a-4603-a72d-a548b2390cb2"
	d := newGCTestDaemon(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(issueGCBatchResponse{Issues: []IssueGCCheckResult{{ID: "issue", Deleted: true}}})
	}))
	d.cfg.GCRepoMaintenanceEnabled = false
	taskDir := createTaskDir(t, d.cfg.WorkspacesRoot, workspaceID, "task-abcd", &execenv.GCMeta{
		Kind: execenv.GCKindIssue, IssueID: "issue", WorkspaceID: workspaceID,
	})
	meta, err := json.Marshal(execenv.GCMeta{Kind: execenv.GCKindIssue, IssueID: "issue", WorkspaceID: "another-workspace"})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(taskDir, ".gc_meta.json"), meta, 0o644); err != nil {
		t.Fatal(err)
	}
	d.runGC(context.Background())
	if _, err := os.Stat(taskDir); err != nil {
		t.Fatalf("directory with mismatched metadata was removed: %v", err)
	}
}

func TestGCDeletedIssueRetriesPartialRemoval(t *testing.T) {
	const workspaceID = "a05b0e10-ee7a-4603-a72d-a548b2390cb2"
	d := newGCTestDaemon(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(issueGCBatchResponse{Issues: []IssueGCCheckResult{{ID: "issue", Deleted: true}}})
	}))
	d.cfg.GCRepoMaintenanceEnabled = false
	taskDir := createTaskDir(t, d.cfg.WorkspacesRoot, workspaceID, "task-abcd", &execenv.GCMeta{
		Kind: execenv.GCKindIssue, IssueID: "issue", WorkspaceID: workspaceID,
	})
	workDir := filepath.Join(taskDir, "workdir")
	if err := os.MkdirAll(workDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(workDir, "keep"), []byte("task data"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(workDir, 0o500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(workDir, 0o755) })
	if err := os.WriteFile(filepath.Join(workDir, "permission-probe"), nil, 0o644); err == nil {
		t.Skip("filesystem or user does not enforce directory write permissions")
	}
	original := make(map[string][]byte)
	for _, name := range []string{".task_owner", ".gc_meta.json"} {
		data, err := os.ReadFile(filepath.Join(taskDir, name))
		if err != nil {
			t.Fatal(err)
		}
		original[name] = data
	}
	d.runGC(context.Background())
	if _, err := os.Stat(workDir); err != nil {
		t.Fatalf("first cleanup must leave the blocked workdir: %v", err)
	}
	for name, data := range original {
		remaining, err := os.ReadFile(filepath.Join(taskDir, name))
		if err != nil || string(remaining) != string(data) {
			t.Fatalf("partial cleanup lost retry identity %s: error=%v", name, err)
		}
	}
	if err := os.Chmod(workDir, 0o755); err != nil {
		t.Fatal(err)
	}
	d.runGC(context.Background())
	if _, err := os.Stat(taskDir); !os.IsNotExist(err) {
		t.Fatalf("second cleanup did not remove the repaired environment: %v", err)
	}
}

func TestGCDeletedIssueRetriesRootRemoval(t *testing.T) {
	const workspaceID = "a05b0e10-ee7a-4603-a72d-a548b2390cb2"
	d := newGCTestDaemon(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(issueGCBatchResponse{Issues: []IssueGCCheckResult{{ID: "issue", Deleted: true}}})
	}))
	d.cfg.GCRepoMaintenanceEnabled = false
	taskDir := createTaskDir(t, d.cfg.WorkspacesRoot, workspaceID, "task-abcd", &execenv.GCMeta{
		Kind: execenv.GCKindIssue, IssueID: "issue", WorkspaceID: workspaceID,
	})
	parent := filepath.Dir(taskDir)
	if err := os.Chmod(parent, 0o500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(parent, 0o755) })
	if err := os.WriteFile(filepath.Join(parent, "permission-probe"), nil, 0o644); err == nil {
		t.Skip("filesystem or user does not enforce directory write permissions")
	}
	d.runGC(context.Background())
	if _, err := d.gcTaskDirOwner(taskDir); err != nil {
		t.Fatalf("failed root removal must preserve valid ownership: %v", err)
	}
	meta, err := execenv.ReadGCMeta(taskDir)
	if err != nil || meta.IssueID != "issue" || meta.WorkspaceID != workspaceID {
		t.Fatalf("failed root removal lost parent identity: meta=%+v error=%v", meta, err)
	}
	if err := os.Chmod(parent, 0o755); err != nil {
		t.Fatal(err)
	}
	d.runGC(context.Background())
	if _, err := os.Stat(taskDir); !os.IsNotExist(err) {
		t.Fatalf("second cleanup did not remove the repaired root: %v", err)
	}
}

func TestGCLoopDeletionWakeupRunsBeforeInterval(t *testing.T) {
	const workspaceID = "a05b0e10-ee7a-4603-a72d-a548b2390cb2"
	checked := make(chan struct{}, 1)
	d := newGCTestDaemon(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(issueGCBatchResponse{Issues: []IssueGCCheckResult{{ID: "issue", Deleted: true}}})
		select {
		case checked <- struct{}{}:
		default:
		}
	}))
	d.cfg.GCRepoMaintenanceEnabled = false
	taskDir := createTaskDir(t, d.cfg.WorkspacesRoot, workspaceID, "task-abcd", &execenv.GCMeta{
		Kind: execenv.GCKindIssue, IssueID: "issue", WorkspaceID: workspaceID,
	})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		d.gcLoop(ctx)
	}()
	defer func() { cancel(); <-done }()
	d.signalGC()
	select {
	case <-checked:
	case <-time.After(5 * time.Second):
		t.Fatal("deletion hint did not wake GC before the startup delay")
	}
	deadline := time.NewTimer(5 * time.Second)
	defer deadline.Stop()
	recheck := time.NewTicker(10 * time.Millisecond)
	defer recheck.Stop()
	for {
		if _, err := os.Stat(taskDir); os.IsNotExist(err) {
			break
		}
		select {
		case <-deadline.C:
			t.Fatal("confirmed deleted environment was not reclaimed")
		case <-recheck.C:
		}
	}
}

func TestSignalGCIsCoalescedAndHonorsDisabled(t *testing.T) {
	d := &Daemon{cfg: Config{GCEnabled: true}, gcWakeups: make(chan struct{}, 1)}
	d.signalGC()
	d.signalGC()
	if len(d.gcWakeups) != 1 {
		t.Fatal("duplicate GC hints were not coalesced")
	}
	<-d.gcWakeups
	d.cfg.GCEnabled = false
	d.signalGC()
	if len(d.gcWakeups) != 0 {
		t.Fatal("disabled GC was signalled")
	}
}
