package service

import "testing"

func TestPRConditionSnapshotIdentity(t *testing.T) {
	for _, tc := range []struct {
		name, head, snapshotHead, base, snapshotBase string
		want                                         bool
	}{
		{"current", "sha", "sha", "main", "main", true},
		{"old head", "new", "old", "main", "main", false},
		{"retarget", "sha", "sha", "release", "main", false},
		{"missing target", "sha", "sha", "main", "", false},
		{"missing head", "", "", "main", "main", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := prConditionSnapshotCurrent(tc.head, tc.snapshotHead, tc.base, tc.snapshotBase); got != tc.want {
				t.Fatalf("current=%v want %v", got, tc.want)
			}
		})
	}
}
