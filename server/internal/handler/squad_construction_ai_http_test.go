package handler

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/pkg/llm"
)

// These HTTP cases need no database themselves. The handler package TestMain
// owns a DB fixture, so compile them without running that suite unless authorized.
func TestConstructionAIHTTPRejectsBeforeDatabaseOrModel(t *testing.T) {
	zero, err := llm.Retries(0)
	if err != nil {
		t.Fatal(err)
	}
	configured := llm.New(llm.Config{APIKey: "fake-not-used", DefaultModel: "platform-default", MaxRetries: zero})
	withRetries := llm.New(llm.Config{APIKey: "fake-not-used", DefaultModel: "platform-default"})
	cases := []struct {
		name   string
		body   string
		client *llm.Client
		status int
	}{
		{"malformed", `{`, nil, http.StatusBadRequest},
		{"trailing", `{} {}`, nil, http.StatusBadRequest},
		{"unknown authority", `{"method":"model","api_key":"secret"}`, nil, http.StatusBadRequest},
		{"unknown method", `{"method":"execute"}`, nil, http.StatusBadRequest},
		{"unconfigured", `{"method":"model","model":"platform-default","acknowledged":true}`, nil, http.StatusServiceUnavailable},
		{"automatic retries", `{"method":"model","model":"platform-default","acknowledged":true}`, withRetries, http.StatusServiceUnavailable},
		{"no fee consent", `{"method":"model","model":"platform-default","acknowledged":false}`, configured, http.StatusBadRequest},
		{"arbitrary model", `{"method":"model","model":"other","acknowledged":true}`, configured, http.StatusBadRequest},
		{"oversize", strings.Repeat(" ", constructionAIMaxPayload+1) + `{}`, nil, http.StatusBadRequest},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			h := &Handler{LLM: tc.client}
			response := httptest.NewRecorder()
			h.SuggestSquadConstruction(response, httptest.NewRequest(http.MethodPost, "/api/squads/construction/suggest", strings.NewReader(tc.body)))
			if response.Code != tc.status {
				t.Fatalf("status=%d want=%d body=%s", response.Code, tc.status, response.Body.String())
			}
		})
	}
}
