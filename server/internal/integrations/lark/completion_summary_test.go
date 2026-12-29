package lark

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/tasksummary"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestCompletionSummaryCard(t *testing.T) {
	for _, outcome := range []string{"success", "error", "missing"} {
		t.Run(outcome, func(t *testing.T) {
			client := &fakeAPIClient{mdCardReturn: "message"}
			if outcome == "error" {
				client.mdCardErr = errors.New("private-secret")
			}
			if outcome == "missing" {
				client.mdCardReturn = ""
			}
			row := db.ChannelInstallation{Config: []byte(`{"app_id":"app","app_secret_encrypted":"Y2lwaGVy","region":"lark"}`)}
			id, err := SendCompletionSummary(context.Background(), client, fakeCredentials{secret: "private-secret"}, row, tasksummary.Target{ChatID: "chat"}, tasksummary.Summary{Title: "Task", Markdown: "**done**"})
			if outcome == "success" {
				if err != nil || id != "message" {
					t.Fatalf("send: %q %v", id, err)
				}
			} else if err == nil || strings.Contains(err.Error(), "private-secret") {
				t.Fatalf("unsafe error: %v", err)
			}
			if len(client.mdCardSent) != 1 || len(client.patched) != 0 {
				t.Fatal("summary must be a new card")
			}
			p := client.mdCardSent[0]
			if p.ChatID != "chat" || p.Summary != "Task" || p.Markdown != "# Task\n\n**done**" || p.ReplyTarget.IsSet() {
				t.Fatalf("wrong card: chat %s summary %s", p.ChatID, p.Summary)
			}
		})
	}
}
