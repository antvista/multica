package daemonws

import (
	"encoding/json"
	"testing"

	"github.com/multica-ai/multica/server/internal/realtime"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

func TestNotifyIssueDeleted(t *testing.T) {
	hub := NewHub()
	local := attachDaemonWorkspaceTestClient(hub, "ws-1")
	foreign := attachDaemonWorkspaceTestClient(hub, "ws-2")
	relay := &recordingRelayPublisher{}
	NewRelayNotifier(hub, relay).NotifyIssueDeleted("ws-1", "issue-1")
	if relay.scopeType != realtime.ScopeDaemonRuntime || relay.scopeID != "ws-1" || relay.exclude != "" || relay.eventID == "" {
		t.Fatalf("unexpected relay envelope: %+v", relay)
	}
	select {
	case frame := <-local.send:
		var msg protocol.Message
		if err := json.Unmarshal(frame, &msg); err != nil {
			t.Fatal(err)
		}
		var payload protocol.IssueDeletedPayload
		if err := json.Unmarshal(msg.Payload, &payload); err != nil {
			t.Fatal(err)
		}
		if msg.Type != protocol.EventDaemonIssueDeleted || payload.WorkspaceID != "ws-1" || payload.IssueID != "issue-1" {
			t.Fatalf("unexpected issue deletion: %+v, %+v", msg, payload)
		}
	default:
		t.Fatal("expected local delivery before relay loopback")
	}
	hub.DeliverDaemonRuntime(relay.scopeID, relay.frame, relay.eventID)
	select {
	case frame := <-local.send:
		t.Fatalf("duplicate loopback: %s", frame)
	default:
	}
	select {
	case frame := <-foreign.send:
		t.Fatalf("cross-workspace delivery: %s", frame)
	default:
	}
}

func TestDeliverDaemonRuntimeIssueDeletedValidatesScope(t *testing.T) {
	for _, tc := range []struct {
		name, scope, workspace, issue string
	}{
		{"valid", "ws-1", "ws-1", "issue-1"},
		{"wrong scope", "ws-2", "ws-1", "issue-1"},
		{"empty scope", "", "ws-1", "issue-1"},
		{"empty workspace", "ws-1", "", "issue-1"},
		{"empty issue", "ws-1", "ws-1", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			hub := NewHub()
			local := attachDaemonWorkspaceTestClient(hub, "ws-1")
			frame, err := issueDeletedFrame(tc.workspace, tc.issue)
			if err != nil {
				t.Fatal(err)
			}
			hub.DeliverDaemonRuntime(tc.scope, frame, "event-1")
			select {
			case <-local.send:
				if tc.name != "valid" {
					t.Fatal("invalid deletion was delivered")
				}
			default:
				if tc.name == "valid" {
					t.Fatal("valid deletion was not delivered")
				}
			}
		})
	}
}

func TestNotifyIssueDeletedIgnoresEmptyIDs(t *testing.T) {
	hub := NewHub()
	local := attachDaemonWorkspaceTestClient(hub, "ws-1")
	relay := &recordingRelayPublisher{}
	notifier := NewRelayNotifier(hub, relay)
	notifier.NotifyIssueDeleted("", "issue-1")
	notifier.NotifyIssueDeleted("ws-1", "")
	hub.NotifyIssueDeleted("", "issue-1")
	hub.NotifyIssueDeleted("ws-1", "")
	if relay.eventID != "" || len(local.send) != 0 {
		t.Fatal("empty identity must not publish or deliver")
	}
}
