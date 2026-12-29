package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/tasksummary"
	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestCompletionSummaryRequestValidation(t *testing.T) {
	for _, body := range []string{`{}`, `{"enabled":null}`, `{"enabled":"true"}`, `{"enabled":1}`, `{"enabled":true,"target_id":2}`, `{"enabled":false,"unknown":true}`, `{"enabled":false} {}`} {
		if _, err := decodeCompletionSummaryRequest(strings.NewReader(body)); err == nil {
			t.Errorf("accepted invalid request %s", body)
		}
	}
	for _, body := range []string{`{"enabled":false,"target_id":null}`, `{"enabled":true,"target_id":"session"}`} {
		if _, err := decodeCompletionSummaryRequest(strings.NewReader(body)); err != nil {
			t.Errorf("rejected valid request %s: %v", body, err)
		}
	}
}

func TestCompletionSummaryManagerRules(t *testing.T) {
	for _, tc := range []struct {
		name, owner, user, role string
		machine, want           bool
	}{
		{"agent owner", "human", "human", "member", false, true},
		{"workspace admin", "other", "human", "admin", false, true},
		{"workspace owner", "other", "human", "owner", false, true},
		{"member", "other", "human", "member", false, false},
		{"machine", "human", "human", "owner", true, false},
		{"anonymous", "", "", "owner", false, false},
	} {
		if got := completionSummaryManagerAllowed(tc.machine, tc.owner, tc.user, tc.role); got != tc.want {
			t.Errorf("%s management=%v want=%v", tc.name, got, tc.want)
		}
	}
	h := &Handler{}
	for _, source := range []string{"task_token", "cloud_pat"} {
		for _, call := range []http.HandlerFunc{h.PutAgentCompletionSummary, h.RetryAgentCompletionSummary} {
			r := httptest.NewRequest(http.MethodPut, "/", strings.NewReader(`{"enabled":true}`))
			r.Header.Set("X-Actor-Source", source)
			testutil.Call(t, call, r).Want(http.StatusForbidden)
		}
	}
}

type handlerCompletionSender struct{}

func (handlerCompletionSender) Supports(kind string) bool { return kind == "wecom" || kind == "feishu" }
func (handlerCompletionSender) Send(context.Context, tasksummary.Target, tasksummary.Summary) (string, error) {
	panic("configuration tests must not send messages")
}
func summaryRequest(agent, installation, method string, body any) *http.Request {
	r := withURLParam(newRequest(method, "/api/agents/"+agent+"/channels/"+installation+"/completion-summary", body), "id", agent)
	chi.RouteContext(r.Context()).URLParams.Add("installationId", installation)
	return r
}

func TestAgentCompletionSummaryBindingsAreIndependent(t *testing.T) {
	agent := dbfx.Agent(t, "independent summary settings", "")
	sessions, installations := []string{}, []string{}
	for _, kind := range []string{"wecom", "feishu"} {
		session := dbfx.ChatSession(t, agent)
		installation := dbfx.Insert(t, "channel_installation", testutil.Cols{"workspace_id": testWorkspaceID, "agent_id": agent, "channel_type": kind, "installer_user_id": testUserID, "status": "active", "config": testutil.Raw("'{}'::jsonb")})
		dbfx.Insert(t, "channel_chat_session_binding", testutil.Cols{"chat_session_id": session, "installation_id": installation, "channel_type": kind, "channel_chat_id": "verified-" + kind, "chat_type": "group"})
		sessions, installations = append(sessions, session), append(installations, installation)
	}
	dbfx.Cleanup(t, "DELETE FROM agent_completion_summary WHERE agent_id=$1", agent)
	h := *testHandler
	h.CompletionSummary = service.NewCompletionSummaryService(h.Queries, h.TxStarter, "")
	h.CompletionSummary.SetSender(handlerCompletionSender{})
	var out completionSummaryResponse
	testutil.Call(t, h.PutAgentCompletionSummary, summaryRequest(agent, installations[0], http.MethodPut, map[string]any{"enabled": true, "target_id": sessions[0]})).Want(http.StatusOK)
	testutil.Call(t, h.GetAgentCompletionSummary, summaryRequest(agent, installations[1], http.MethodGet, nil)).Want(http.StatusOK).JSON(&out)
	if out.Enabled || len(out.Targets) != 1 || out.Targets[0].ID != sessions[1] {
		t.Fatalf("first binding affected second: %+v", out)
	}
	testutil.Call(t, h.PutAgentCompletionSummary, summaryRequest(agent, installations[1], http.MethodPut, map[string]any{"enabled": true, "target_id": sessions[0]})).Want(http.StatusBadRequest)
	testutil.Call(t, h.PutAgentCompletionSummary, summaryRequest(agent, installations[1], http.MethodPut, map[string]any{"enabled": true, "target_id": sessions[1]})).Want(http.StatusOK)
	issue := dbfx.Issue(t, "two channel deliveries")
	deliveries := []string{}
	for i, installation := range installations {
		deliveries = append(deliveries, dbfx.Insert(t, "completion_summary_delivery", testutil.Cols{"workspace_id": testWorkspaceID, "agent_id": agent, "issue_id": issue, "issue_revision": 1, "issue_identifier": "SUM-1", "target_id": sessions[i], "installation_id": installation, "title": "summary", "rendered_markdown": "existing result"}))
	}
	testutil.Call(t, h.PutAgentCompletionSummary, summaryRequest(agent, installations[0], http.MethodPut, map[string]any{"enabled": false, "target_id": nil})).Want(http.StatusOK)
	testutil.Call(t, h.GetAgentCompletionSummary, summaryRequest(agent, installations[1], http.MethodGet, nil)).Want(http.StatusOK).JSON(&out)
	if !out.Enabled || out.LastDelivery == nil || out.LastDelivery.ID != deliveries[1] || out.LastDelivery.Status != "pending" {
		t.Fatalf("disabling first changed second: %+v", out)
	}
	if n := dbfx.Count(t, "SELECT count(*) FROM completion_summary_delivery WHERE id=$1 AND status='cancelled'", deliveries[0]); n != 1 {
		t.Fatal("first binding pending work was not cancelled")
	}
	dbfx.Exec(t, "UPDATE completion_summary_delivery SET status='failed' WHERE id=$1", deliveries[0])
	r := summaryRequest(agent, installations[1], http.MethodPost, nil)
	chi.RouteContext(r.Context()).URLParams.Add("deliveryId", deliveries[0])
	testutil.Call(t, h.RetryAgentCompletionSummary, r).Want(http.StatusConflict)
	if n := dbfx.Count(t, "SELECT count(*) FROM completion_summary_delivery WHERE id=$1 AND status='failed'", deliveries[0]); n != 1 {
		t.Fatal("foreign binding retry changed delivery")
	}
}

func TestAgentCompletionSummaryConfigurationScope(t *testing.T) {
	agent := dbfx.Agent(t, "summary settings", "")
	session := dbfx.ChatSession(t, agent)
	installation := dbfx.Insert(t, "channel_installation", testutil.Cols{"workspace_id": testWorkspaceID, "agent_id": agent, "channel_type": "wecom", "installer_user_id": testUserID, "status": "active", "config": testutil.Raw("'{}'::jsonb")})
	dbfx.Insert(t, "channel_chat_session_binding", testutil.Cols{"chat_session_id": session, "installation_id": installation, "channel_type": "wecom", "channel_chat_id": "verified", "chat_type": "group"})
	dbfx.Cleanup(t, "DELETE FROM agent_completion_summary WHERE agent_id=$1", agent)
	h := *testHandler
	h.CompletionSummary = service.NewCompletionSummaryService(h.Queries, h.TxStarter, "")
	h.CompletionSummary.SetSender(handlerCompletionSender{})
	var out completionSummaryResponse
	testutil.Call(t, h.GetAgentCompletionSummary, summaryRequest(agent, installation, http.MethodGet, nil)).Want(http.StatusOK).JSON(&out)
	if out.Enabled || !out.CanManage || !out.Available || len(out.Targets) != 1 || out.Targets[0].ID != session {
		t.Fatalf("initial settings=%+v", out)
	}
	testutil.Call(t, h.PutAgentCompletionSummary, summaryRequest(agent, installation, http.MethodPut, map[string]any{"enabled": true, "target_id": session})).Want(http.StatusOK).JSON(&out)
	if !out.Enabled || out.TargetID == nil || *out.TargetID != session {
		t.Fatalf("saved settings=%+v", out)
	}
	otherAgent := dbfx.Agent(t, "another summary agent", "")
	testutil.Call(t, h.PutAgentCompletionSummary, summaryRequest(otherAgent, installation, http.MethodPut, map[string]any{"enabled": true, "target_id": session})).Want(http.StatusNotFound)
	r := summaryRequest(agent, installation, http.MethodGet, nil)
	r.Header.Set("X-Workspace-ID", "00000000-0000-4000-8000-000000000999")
	testutil.Call(t, h.GetAgentCompletionSummary, r).Want(http.StatusNotFound)
	user := dbfx.User(t, "summary reader", "summary-reader@test.invalid")
	dbfx.Member(t, testWorkspaceID, user, "member")
	dbfx.Exec(t, "UPDATE agent SET visibility='public' WHERE id=$1", agent)
	r = summaryRequest(agent, installation, http.MethodPut, map[string]any{"enabled": false, "target_id": nil})
	r.Header.Set("X-User-ID", user)
	testutil.Call(t, h.PutAgentCompletionSummary, r).Want(http.StatusForbidden)
	dbfx.Exec(t, "UPDATE channel_installation SET status='revoked' WHERE id=$1", installation)
	testutil.Call(t, h.PutAgentCompletionSummary, summaryRequest(agent, installation, http.MethodPut, map[string]any{"enabled": true, "target_id": session})).Want(http.StatusBadRequest)
	testutil.Call(t, h.PutAgentCompletionSummary, summaryRequest(agent, installation, http.MethodPut, map[string]any{"enabled": false, "target_id": nil})).Want(http.StatusOK).JSON(&out)
	if out.Enabled || out.Available || out.TargetID != nil {
		t.Fatalf("disabled settings=%+v", out)
	}
	r = summaryRequest(agent, installation, http.MethodPost, nil)
	chi.RouteContext(r.Context()).URLParams.Add("deliveryId", "00000000-0000-4000-8000-000000000999")
	testutil.Call(t, h.RetryAgentCompletionSummary, r).Want(http.StatusConflict)
}
