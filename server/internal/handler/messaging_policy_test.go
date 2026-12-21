package handler

import (
	"context"
	"encoding/json"
	"github.com/multica-ai/multica/server/internal/integrations/slack"
	"github.com/multica-ai/multica/server/internal/integrations/telegram"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util/secretbox"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestRetiredMessagingHistoryRemainsListableAndRevocable(t *testing.T) {
	box, err := secretbox.New(make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	h := *testHandler
	h.SlackInstall, err = slack.NewInstallService(h.Queries, testPool, box, slog.Default())
	if err != nil {
		t.Fatal(err)
	}
	h.TelegramInstall, err = telegram.NewInstallService(h.Queries, testPool, box, slog.Default())
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range []struct {
		kind         string
		list, revoke func(http.ResponseWriter, *http.Request)
	}{{"slack", h.ListSlackInstallations, h.RevokeSlackInstallation}, {"telegram", h.ListTelegramInstallations, h.RevokeTelegramInstallation}} {
		t.Run(item.kind, func(t *testing.T) {
			agent := createHandlerTestAgent(t, "retired-channel-history-"+item.kind, nil)
			id := dbfx.Insert(t, "channel_installation", testutil.Cols{"workspace_id": testWorkspaceID, "agent_id": agent, "channel_type": item.kind, "config": []byte(`{}`), "installer_user_id": testUserID, "status": "active"})
			w := httptest.NewRecorder()
			item.list(w, withURLParam(newRequest(http.MethodGet, "/", nil), "id", testWorkspaceID))
			var result struct {
				Configured bool `json:"configured"`
				Supported  bool `json:"install_supported"`
				Rows       []struct {
					ID string `json:"id"`
				} `json:"installations"`
			}
			if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &result) != nil {
				t.Fatalf("list failed %d", w.Code)
			}
			found := false
			for _, row := range result.Rows {
				if row.ID == id {
					found = true
				}
			}
			if !found || result.Configured || result.Supported {
				t.Fatal("history missing or disabled channel reported enabled")
			}
			w = httptest.NewRecorder()
			item.revoke(w, withURLParams(newRequest(http.MethodDelete, "/", nil), "id", testWorkspaceID, "installationId", id))
			if w.Code != http.StatusNoContent {
				t.Fatalf("revoke failed %d %s", w.Code, w.Body.String())
			}
			var status string
			if err := testPool.QueryRow(context.Background(), "SELECT status FROM channel_installation WHERE id=$1", id).Scan(&status); err != nil || status != "revoked" {
				t.Fatal("history deleted instead of soft revocation")
			}
		})
	}
}

func TestRetiredMessagingChannelsCannotInstallEvenWithServices(t *testing.T) {
	h := &Handler{SlackInstall: new(slack.InstallService), TelegramInstall: new(telegram.InstallService)}
	for _, test := range []struct {
		name string
		run  func(http.ResponseWriter, *http.Request)
	}{{"slack", h.RegisterSlackBYO}, {"telegram", h.RegisterTelegramBot}} {
		t.Run(test.name, func(t *testing.T) {
			w := httptest.NewRecorder()
			test.run(w, httptest.NewRequest(http.MethodPost, "/", nil))
			if w.Code != http.StatusForbidden || !strings.Contains(w.Body.String(), "channel_disabled") {
				t.Fatalf("expected disabled policy, got %d %s", w.Code, w.Body.String())
			}
		})
	}
}
