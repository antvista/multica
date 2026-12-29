package wecom

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/tasksummary"
)

func TestCompletionSummarySocketACK(t *testing.T) {
	if NewCompletionSummarySender(nil) != nil {
		t.Fatal("missing registry advertised")
	}
	for _, outcome := range []string{"success", "refused", "missing", "offline"} {
		for _, kind := range []string{"p2p", "group"} {
			t.Run(kind+"/"+outcome, func(t *testing.T) {
				reg := newSendersRegistry()
				conn := &recordingConn{}
				s := conn.autoAck(newWSSender(conn, nil))
				s.ackTimeout = 5 * time.Millisecond
				if outcome == "refused" {
					conn.refuseCode = 40001
				}
				if outcome == "missing" {
					conn.swallowAckFromSend = 1
				}
				target := tasksummary.Target{InstallationID: registryUUID(1), ChatID: "chat", ChatType: kind}
				if outcome != "offline" {
					reg.set(target.InstallationID, s)
				}
				id, err := NewCompletionSummarySender(reg)(context.Background(), target, tasksummary.Summary{Title: "Task", Markdown: "done"})
				if outcome == "success" {
					if err != nil || id != "" {
						t.Fatalf("send: %q %v", id, err)
					}
				} else if err == nil {
					t.Fatal("missing/refused ACK succeeded")
				}
				if outcome == "offline" {
					if !errors.Is(err, errNoLiveConnection) {
						t.Fatalf("offline: %v", err)
					}
					return
				}
				if len(conn.frames) != 1 || conn.frames[0].Cmd != cmdSendMsg {
					t.Fatal("not an independent push")
				}
				var body map[string]any
				_ = json.Unmarshal(conn.frames[0].Body, &body)
				want := float64(1)
				if kind == "group" {
					want = 2
				}
				if body["chatid"] != "chat" || body["chat_type"] != want || !strings.Contains(string(conn.frames[0].Body), "Task") {
					t.Fatal("wrong socket target or content")
				}
			})
		}
	}
}
