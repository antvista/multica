package daemon

import (
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

func TestIssueDeletedWakeupReconcilesThroughGC(t *testing.T) {
	upgrader := websocket.Upgrader{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		_ = conn.WriteJSON(protocol.Message{Type: protocol.EventDaemonIssueDeleted, Payload: marshalRaw(protocol.IssueDeletedPayload{})})
		_ = conn.WriteJSON(protocol.Message{Type: protocol.EventDaemonIssueDeleted, Payload: marshalRaw(protocol.IssueDeletedPayload{
			WorkspaceID: "workspace", IssueID: "issue",
		})})
	}))
	defer server.Close()
	conn, _, err := websocket.DefaultDialer.Dial(taskWakeupTestWSURL(server.URL), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	d := New(Config{GCEnabled: true}, slog.Default())
	done := make(chan struct{})
	go func() {
		defer close(done)
		_ = d.readTaskWakeupMessages(conn, make(chan taskWakeup, 1))
	}()
	defer func() { _ = conn.Close(); <-done }()
	select {
	case <-d.gcWakeups:
	case <-time.After(5 * time.Second):
		t.Fatal("valid issue deletion hint did not wake GC")
	}
}
