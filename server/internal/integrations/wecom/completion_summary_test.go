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

func TestCompletionSummaryTemplateValidation(t *testing.T) {
	for _, scenario := range []string{"legacy", "missing URL", "unsafe URL", "oversized", "too many sections"} {
		card := tasksummary.BuildCompletionCard(tasksummary.CompletionFacts{Identifier: "SUM-1", Title: "Task", Status: "done", Actions: []tasksummary.CardAction{{Label: "查看任务", URL: "https://multica.test/task"}}})
		switch scenario {
		case "legacy":
			card = tasksummary.Card{}
		case "missing URL":
			card.Actions = nil
		case "unsafe URL":
			card.Actions[0].URL = "https://multica.test/?access_token=secret"
		case "oversized":
			card.Sections[0].Lines = []string{strings.Repeat("风险", 10000)}
		case "too many sections":
			card.Sections = append(card.Sections, tasksummary.CardSection{Title: "more"})
		}
		reg, conn := newSendersRegistry(), &recordingConn{}
		reg.set(registryUUID(1), conn.autoAck(newWSSender(conn, nil)))
		_, err := NewCompletionSummarySender(reg)(context.Background(), tasksummary.Target{InstallationID: registryUUID(1), ChatID: "chat", ChatType: "p2p"}, tasksummary.Summary{Title: "Legacy", Markdown: "text", Card: card})
		if err == nil || len(conn.frames) != 0 {
			t.Fatalf("invalid card %s sent or fell back", scenario)
		}
	}
}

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
				id, err := NewCompletionSummarySender(reg)(context.Background(), target, tasksummary.Summary{Card: tasksummary.BuildCompletionCard(tasksummary.CompletionFacts{Identifier: "SUM-1", Title: "Task", Status: "done", Actions: []tasksummary.CardAction{{Label: "查看任务", URL: "https://multica.test/team/issues/id"}}})})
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
				if body["msgtype"] != "template_card" || body["text"] != nil {
					t.Fatal("summary is not a native template card")
				}
				card := body["template_card"].(map[string]any)
				if card["card_type"] != "text_notice" || len(card["horizontal_content_list"].([]any)) > 6 || len(card["jump_list"].([]any)) != 1 {
					t.Fatal("native sections or actions missing")
				}
				quote := card["quote_area"].(map[string]any)["quote_text"].(string)
				for _, want := range []string{"验证与部署", "合并与来源", "遗留风险", "下一步", "未核验"} {
					if !strings.Contains(quote, want) {
						t.Fatalf("required section omitted: %s", want)
					}
				}
				for _, field := range card["horizontal_content_list"].([]any) {
					if len([]rune(field.(map[string]any)["value"].(string))) > 26 {
						t.Fatal("long text placed in short horizontal field")
					}
				}
				if card["card_action"].(map[string]any)["url"] != "https://multica.test/team/issues/id" {
					t.Fatal("wrong card action")
				}
				if body["chatid"] != "chat" || body["chat_type"] != want || !strings.Contains(string(conn.frames[0].Body), "Task") {
					t.Fatal("wrong socket target or content")
				}
			})
		}
	}
}
