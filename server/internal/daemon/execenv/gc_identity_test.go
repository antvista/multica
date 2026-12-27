package execenv

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestWriteGCIdentityDoesNotMarkCompletionOrReplaceMetadata(t *testing.T) {
	root := t.TempDir()
	identity := GCMeta{Kind: GCKindIssue, IssueID: "issue", WorkspaceID: "workspace", LocalDirectory: true, CompletedAt: time.Now()}
	if err := WriteGCIdentity(root, identity); err != nil {
		t.Fatal(err)
	}
	meta, err := ReadGCMeta(root)
	if err != nil {
		t.Fatal(err)
	}
	if meta.IssueID != identity.IssueID || meta.WorkspaceID != identity.WorkspaceID || !meta.LocalDirectory || !meta.CompletedAt.IsZero() {
		t.Fatalf("unexpected initial identity: %+v", meta)
	}
	if err := WriteGCMeta(root, identity, discardLogger()); err != nil {
		t.Fatal(err)
	}
	original, err := os.ReadFile(filepath.Join(root, gcMetaFile))
	if err != nil {
		t.Fatal(err)
	}
	if err := WriteGCIdentity(root, GCMeta{Kind: GCKindIssue, IssueID: "different"}); err != nil {
		t.Fatal(err)
	}
	content, err := os.ReadFile(filepath.Join(root, gcMetaFile))
	if err != nil || string(content) != string(original) {
		t.Fatalf("existing metadata changed: error=%v", err)
	}
}

func TestWriteGCIdentityDoesNotCreateEnvironment(t *testing.T) {
	root := filepath.Join(t.TempDir(), "missing")
	if err := WriteGCIdentity(root, GCMeta{Kind: GCKindIssue, IssueID: "issue"}); !os.IsNotExist(err) {
		t.Fatalf("write to absent root: %v", err)
	}
	if _, err := os.Stat(root); !os.IsNotExist(err) {
		t.Fatalf("identity writer created an environment: %v", err)
	}
}
