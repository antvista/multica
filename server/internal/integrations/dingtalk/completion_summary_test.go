package dingtalk

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/tasksummary"
)

func TestCompletionSummaryRequiresProviderAcknowledgement(t *testing.T) {
	for _, outcome := range []string{"missing", "refused"} {
		t.Run(outcome, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				if r.URL.Path == accessTokenPath {
					_, _ = w.Write([]byte(`{"accessToken":"tok","expireIn":7200}`))
					return
				}
				if outcome == "refused" {
					w.WriteHeader(http.StatusBadRequest)
					_, _ = w.Write([]byte(`{"message":"private-secret"}`))
					return
				}
				_, _ = w.Write([]byte(`{}`))
			}))
			defer server.Close()
			cfg, _ := json.Marshal(dingtalkBindingConfig{ConversationType: "2", ConversationID: "cid"})
			card := tasksummary.BuildProgressCard(tasksummary.ProgressFacts{Identifier: "SUM-1", Title: "Task", Status: "in_progress", Actions: []tasksummary.CardAction{{Label: "查看任务", URL: "https://multica.test/task"}}})
			_, err := SendCompletionSummary(context.Background(), NewClient(server.Client(), server.URL), json.RawMessage(`{"app_id":"app","app_secret_encrypted":"Y2lwaGVy"}`), func([]byte) ([]byte, error) { return []byte("secret"), nil }, tasksummary.Target{ChatID: "cid", ChatType: "group", Config: cfg}, tasksummary.Summary{Card: card})
			if err == nil || strings.Contains(err.Error(), "private-secret") {
				t.Fatalf("unsafe or missing ACK error: %v", err)
			}
		})
	}
}

func TestCompletionSummaryActionCardTemplates(t *testing.T) {
	for _, n := range []int{0, 1, 2, 3, 4} {
		card := tasksummary.Card{Title: "SUM-1｜任务摘要", Status: "进行中", Tone: "blue", Fields: []tasksummary.CardField{{Label: "状态", Value: "进行中"}}}
		for i := 0; i < n; i++ {
			card.Actions = append(card.Actions, tasksummary.CardAction{Label: "查看入口", URL: "https://multica.test/" + strings.Repeat("a", i+1)})
		}
		key, payload, err := completionSummaryActionCard(card)
		if n == 0 {
			if err == nil {
				t.Fatal("missing URL invented an action")
			}
			continue
		}
		if err != nil {
			t.Fatal(err)
		}
		if n == 1 && key != "sampleActionCard" || n == 2 && key != "sampleActionCard2" || n >= 3 && key != "sampleActionCard3" {
			t.Fatalf("wrong template %s", key)
		}
		if strings.Contains(payload, "sampleMarkdown") || strings.Contains(payload, "actionTitle4") {
			t.Fatal("wrong card format")
		}
	}
	card := tasksummary.Card{Title: "Task", Status: "阻塞", Fields: []tasksummary.CardField{{Label: "风险", Value: strings.Repeat("风险", 9000)}}, Actions: []tasksummary.CardAction{{Label: "查看", URL: "https://multica.test/task"}}}
	if _, _, err := completionSummaryActionCard(card); err == nil {
		t.Fatal("oversized critical facts silently truncated")
	}
}

func TestCompletionSummaryRefreshesTokenOn401(t *testing.T) {
	server := newDingtalkSendServer(t)
	server.failFirstSendAuth = true
	cfg, _ := json.Marshal(dingtalkBindingConfig{ConversationType: "2", ConversationID: "cid"})
	raw := json.RawMessage(`{"app_id":"app","app_secret_encrypted":"Y2lwaGVy"}`)
	card := tasksummary.BuildProgressCard(tasksummary.ProgressFacts{Identifier: "SUM-1", Title: "Task", Status: "in_progress", Actions: []tasksummary.CardAction{{Label: "查看任务", URL: "https://multica.test/task"}}})
	id, err := SendCompletionSummary(context.Background(), NewClient(server.srv.Client(), server.srv.URL), raw, func([]byte) ([]byte, error) { return []byte("secret"), nil }, tasksummary.Target{ChatID: "cid", ChatType: "group", Config: cfg}, tasksummary.Summary{Card: card})
	if err != nil || id == "" || server.sendCalls != 2 || server.tokenCalls != 2 || server.lastBody["msgKey"] != "sampleActionCard" {
		t.Fatalf("refresh did not preserve native card: %v", err)
	}
}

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
			id, err := SendCompletionSummary(context.Background(), NewClient(server.srv.Client(), server.srv.URL), raw, func([]byte) ([]byte, error) { return []byte("private-secret"), nil }, tasksummary.Target{ChatID: "cid", ChatType: chatType, Config: cfg}, tasksummary.Summary{Card: tasksummary.BuildCompletionCard(tasksummary.CompletionFacts{Identifier: "SUM-1", Title: "Task", Status: "done", Actions: []tasksummary.CardAction{{Label: "查看任务", URL: "https://multica.test/team/issues/id"}}})})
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
			if server.lastBody["msgKey"] != "sampleActionCard" {
				t.Fatal("summary is not a native ActionCard")
			}
			var param map[string]string
			if err := json.Unmarshal([]byte(server.lastBody["msgParam"].(string)), &param); err != nil {
				t.Fatal(err)
			}
			if param["singleURL"] != "https://multica.test/team/issues/id" || param["singleTitle"] != "查看任务" || !strings.Contains(param["text"], "未核验") {
				t.Fatal("wrong ActionCard content")
			}
			b, _ := json.Marshal(server.lastBody)
			if strings.Contains(string(b), "private-secret") {
				t.Fatal("secret in message")
			}
		})
	}
}
