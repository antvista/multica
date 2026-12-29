package dingtalk

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/tasksummary"
)

func TestCompletionSummaryExplicitTargets(t *testing.T) {
	for _, kind := range []string{"p2p", "group", "unknown", "mismatch", "missingstaff"} {
		t.Run(kind, func(t *testing.T) {
			server := newDingtalkSendServer(t)
			chatType, convType, staff := "p2p", "1", "staff"
			if kind == "group" {
				chatType = "group"
				convType = "2"
			}
			if kind == "unknown" {
				chatType = "unknown"
			}
			if kind == "mismatch" {
				convType = "2"
			}
			if kind == "missingstaff" {
				staff = ""
			}
			cfg, _ := json.Marshal(dingtalkBindingConfig{ConversationType: convType, ConversationID: "cid", StaffID: staff})
			raw := json.RawMessage(`{"app_id":"app","app_secret_encrypted":"` + base64.StdEncoding.EncodeToString([]byte("cipher")) + `"}`)
			id, err := SendCompletionSummary(context.Background(), NewClient(server.srv.Client(), server.srv.URL), raw, func([]byte) ([]byte, error) { return []byte("private-secret"), nil }, tasksummary.Target{ChatID: "cid", ChatType: chatType, Config: cfg}, tasksummary.Summary{Title: "Task", Markdown: "done"})
			if kind != "group" && kind != "p2p" {
				if err == nil || server.sendCalls != 0 || server.tokenCalls != 0 {
					t.Fatal("invalid binding sent")
				}
				return
			}
			if err != nil || id != "pqk-1" {
				t.Fatalf("send: %q %v", id, err)
			}
			if kind == "group" {
				if server.lastPath != pathSendGroup || server.lastBody["openConversationId"] != "cid" {
					t.Fatal("wrong group target")
				}
			} else if server.lastPath != pathSendP2P || server.lastBody["userIds"].([]any)[0] != "staff" {
				t.Fatal("wrong staff target")
			}
			b, _ := json.Marshal(server.lastBody)
			if strings.Contains(string(b), "private-secret") {
				t.Fatal("secret in message")
			}
		})
	}
}
