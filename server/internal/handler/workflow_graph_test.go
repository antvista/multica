package handler

import (
	"context"
	"encoding/json"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/multica-ai/multica/server/internal/analytics"
	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/workflowgraph"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"net/http"
	"os"
	"strings"
	"testing"
)

func graphTestHandler(t *testing.T) *Handler {
	t.Helper()
	conn, err := testPool.Acquire(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Conn().Close(context.Background()); conn.Release() })
	raw, err := os.ReadFile("../../migrations/609_workflow_graph_state.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	ddl := strings.ReplaceAll(string(raw), "CREATE TABLE IF NOT EXISTS", "CREATE TEMP TABLE")
	if _, err := conn.Exec(context.Background(), ddl); err != nil {
		t.Fatal(err)
	}
	for _, file := range []string{"610_workflow_graph_unique", "611_workflow_graph_run_unique", "612_workflow_graph_run_request", "613_workflow_graph_run_active"} {
		raw, err := os.ReadFile("../../migrations/" + file + ".up.sql")
		if err != nil {
			t.Fatal(err)
		}
		if _, err := conn.Exec(context.Background(), strings.ReplaceAll(string(raw), " CONCURRENTLY", "")); err != nil {
			t.Fatal(err)
		}
	}
	return New(db.New(conn), conn, testHandler.Hub, events.New(), nil, nil, nil, analytics.NoopClient{}, Config{})
}
func TestWorkflowGraphActiveRunBlocksNewTerminalRun(t *testing.T) {
	h := graphTestHandler(t)
	wf := createTestWorkflow(t, "Active graph "+uuid.NewString(), "in_progress")
	project := createWorkflowTestProject(t, "Active graph project")
	setProjectWorkflow(t, project, map[string]any{"workflow_id": wf.ID}).Want(200)
	issue := dbfx.Issue(t, "Active graph issue", testutil.Cols{"project_id": project})
	save := func(graph workflowgraph.Graph, version int64) *testutil.Response {
		return testutil.Call(t, h.SaveWorkflowGraph, withURLParam(workflowRequest("PUT", "/api/issue-workflows/"+wf.ID+"/graph", map[string]any{"graph": graph, "expected_version": version}), "id", wf.ID))
	}
	save(graphFixture(), 0).Want(200)
	var run WorkflowGraphRunResponse
	testutil.Call(t, h.StartWorkflowGraphRun, withURLParam(workflowRequest("POST", "/api/issues/"+issue+"/workflow-runs", map[string]any{"client_request_id": uuid.NewString(), "input": map[string]any{"priority": "high"}}), "id", issue)).Want(201).JSON(&run)
	terminal := workflowgraph.Graph{Version: 1, Entry: "start", Nodes: []workflowgraph.Node{{ID: "start", Type: "start", Next: []string{"end"}}, {ID: "end", Type: "end"}}}
	save(terminal, 1).Want(200)
	testutil.Call(t, h.StartWorkflowGraphRun, withURLParam(workflowRequest("POST", "/api/issues/"+issue+"/workflow-runs", map[string]any{"client_request_id": uuid.NewString(), "input": map[string]any{}}), "id", issue)).Want(409)
	rows, err := h.Queries.ListWorkflowGraphRuns(context.Background(), db.ListWorkflowGraphRunsParams{WorkspaceID: parseUUID(testWorkspaceID), IssueID: parseUUID(issue)})
	if err != nil || len(rows) != 1 || uuidToString(rows[0].ID) != run.ID {
		t.Fatalf("active run hidden by new snapshot: %v %v", rows, err)
	}
}

func graphActionHTTPRequest(issueID, runID, userID string, req graphActionRequest) *http.Request {
	request := withURLParam(newRequest("POST", "/api/issues/"+issueID+"/workflow-runs/"+runID+"/actions", req), "id", issueID)
	chi.RouteContext(request.Context()).URLParams.Add("runId", runID)
	request.Header.Set("X-User-ID", userID)
	return request
}

func TestWorkflowGraphPermissionsVersionsAndActionReplay(t *testing.T) {
	h := graphTestHandler(t)
	wf := createTestWorkflow(t, "Graph permissions "+uuid.NewString(), "in_progress")
	project := createWorkflowTestProject(t, "Graph permissions project")
	setProjectWorkflow(t, project, map[string]any{"workflow_id": wf.ID}).Want(200)
	issue := dbfx.Issue(t, "Graph permissions issue", testutil.Cols{"project_id": project})
	member := dbfx.User(t, "Graph member", uuid.NewString()+"@example.test")
	dbfx.Member(t, testWorkspaceID, member, "member")
	outsider := dbfx.User(t, "Graph outsider", uuid.NewString()+"@example.test")
	save := func(user string, version int64) *http.Request {
		req := withURLParam(newRequest("PUT", "/api/issue-workflows/"+wf.ID+"/graph", map[string]any{"graph": graphFixture(), "expected_version": version}), "id", wf.ID)
		req.Header.Set("X-User-ID", user)
		return req
	}
	testutil.Call(t, h.SaveWorkflowGraph, save(member, 0)).Want(403)
	testutil.Call(t, h.SaveWorkflowGraph, save(outsider, 0)).Want(404)
	testutil.Call(t, h.SaveWorkflowGraph, save(testUserID, 0)).Want(200)
	testutil.Call(t, h.SaveWorkflowGraph, save(testUserID, 0)).Want(409)
	machineSave := save(testUserID, 1)
	machineSave.Header.Set("X-Actor-Source", "cloud_pat")
	testutil.Call(t, h.SaveWorkflowGraph, machineSave).Want(403)
	read := withURLParam(newRequest("GET", "/api/issue-workflows/"+wf.ID+"/graph", nil), "id", wf.ID)
	read.Header.Set("X-User-ID", member)
	testutil.Call(t, h.GetWorkflowGraph, read).Want(200)
	cross := read.Clone(read.Context())
	cross.Header.Set("X-Workspace-ID", uuid.NewString())
	testutil.Call(t, h.GetWorkflowGraph, cross).Want(404)
	var run WorkflowGraphRunResponse
	start := withURLParam(newRequest("POST", "/api/issues/"+issue+"/workflow-runs", map[string]any{"client_request_id": uuid.NewString(), "input": map[string]any{"priority": "high"}}), "id", issue)
	start.Header.Set("X-User-ID", member)
	testutil.Call(t, h.StartWorkflowGraphRun, start).Want(201).JSON(&run)
	action := graphActionRequest{ClientRequestID: uuid.NewString(), ExpectedRevision: run.Revision, Action: workflowgraph.Action{Type: "start", NodeID: "left", Attempt: 1}}
	testutil.Call(t, h.ApplyWorkflowGraphAction, graphActionHTTPRequest(issue, run.ID, outsider, action)).Want(404)
	req := graphActionHTTPRequest(issue, run.ID, member, action)
	req.Header.Set("X-Actor-Source", "task_token")
	testutil.Call(t, h.ApplyWorkflowGraphAction, req).Want(403)
	var applied, replay WorkflowGraphRunResponse
	testutil.Call(t, h.ApplyWorkflowGraphAction, graphActionHTTPRequest(issue, run.ID, member, action)).Want(200).JSON(&applied)
	testutil.Call(t, h.ApplyWorkflowGraphAction, graphActionHTTPRequest(issue, run.ID, member, action)).Want(200).JSON(&replay)
	if applied.Revision != run.Revision+1 || replay.Revision != applied.Revision {
		t.Fatal("replay changed revision")
	}
	changed := action
	changed.Action.NodeID = "right"
	testutil.Call(t, h.ApplyWorkflowGraphAction, graphActionHTTPRequest(issue, run.ID, member, changed)).Want(409)
	changed.ClientRequestID = uuid.NewString()
	testutil.Call(t, h.ApplyWorkflowGraphAction, graphActionHTTPRequest(issue, run.ID, member, changed)).Want(409)
	other := dbfx.User(t, "Graph other member", uuid.NewString()+"@example.test")
	dbfx.Member(t, testWorkspaceID, other, "member")
	changed.ExpectedRevision = applied.Revision
	testutil.Call(t, h.ApplyWorkflowGraphAction, graphActionHTTPRequest(issue, run.ID, other, changed)).Want(403)
	changed.Action = workflowgraph.Action{Type: "cancel"}
	testutil.Call(t, h.ApplyWorkflowGraphAction, graphActionHTTPRequest(issue, run.ID, testUserID, changed)).Want(200).JSON(&applied)
	if applied.State.Status != "cancelled" {
		t.Fatal("administrator cancellation failed")
	}
	late := graphActionRequest{ClientRequestID: uuid.NewString(), ExpectedRevision: applied.Revision, Action: workflowgraph.Action{Type: "succeed", NodeID: "left", Attempt: 1}}
	testutil.Call(t, h.ApplyWorkflowGraphAction, graphActionHTTPRequest(issue, run.ID, member, late)).Want(409)
	dbfx.Exec(t, "DELETE FROM member WHERE workspace_id=$1 AND user_id=$2", testWorkspaceID, member)
	readRun := withURLParam(newRequest("GET", "/api/issues/"+issue+"/workflow-runs", nil), "id", issue)
	readRun.Header.Set("X-User-ID", member)
	testutil.Call(t, h.ListWorkflowGraphRuns, readRun).Want(404)
	testutil.Call(t, h.ApplyWorkflowGraphAction, graphActionHTTPRequest(issue, run.ID, member, action)).Want(404)
}

type graphBeforeTransaction struct {
	txStarter
	before func()
}

func (s graphBeforeTransaction) Begin(ctx context.Context) (pgx.Tx, error) {
	s.before()
	return s.txStarter.Begin(ctx)
}
func TestWorkflowGraphRechecksMembershipInsideWriteTransaction(t *testing.T) {
	for _, operation := range []string{"save", "start", "action"} {
		t.Run(operation, func(t *testing.T) {
			h := graphTestHandler(t)
			wf := createTestWorkflow(t, "Graph revoked "+uuid.NewString(), "in_progress")
			project := createWorkflowTestProject(t, "Graph revoked project")
			setProjectWorkflow(t, project, map[string]any{"workflow_id": wf.ID}).Want(200)
			issue := dbfx.Issue(t, "Graph revoked issue", testutil.Cols{"project_id": project})
			user := dbfx.User(t, "Graph revoked user", uuid.NewString()+"@example.test")
			dbfx.Member(t, testWorkspaceID, user, "member")
			dbfx.Exec(t, "UPDATE issue_workflow SET owner_id=$1 WHERE id=$2", user, wf.ID)
			save := withURLParam(newRequest("PUT", "/api/issue-workflows/"+wf.ID+"/graph", map[string]any{"graph": graphFixture(), "expected_version": 0}), "id", wf.ID)
			save.Header.Set("X-User-ID", user)
			var run WorkflowGraphRunResponse
			start := func() *http.Request {
				req := withURLParam(newRequest("POST", "/api/issues/"+issue+"/workflow-runs", map[string]any{"client_request_id": uuid.NewString(), "input": map[string]any{"priority": "high"}}), "id", issue)
				req.Header.Set("X-User-ID", user)
				return req
			}
			if operation != "save" {
				testutil.Call(t, h.SaveWorkflowGraph, save).Want(200)
			}
			if operation == "action" {
				testutil.Call(t, h.StartWorkflowGraphRun, start()).Want(201).JSON(&run)
			}
			h.TxStarter = graphBeforeTransaction{txStarter: h.TxStarter, before: func() { dbfx.Exec(t, "DELETE FROM member WHERE workspace_id=$1 AND user_id=$2", testWorkspaceID, user) }}
			switch operation {
			case "save":
				testutil.Call(t, h.SaveWorkflowGraph, save).Want(404)
			case "start":
				testutil.Call(t, h.StartWorkflowGraphRun, start()).Want(404)
			case "action":
				testutil.Call(t, h.ApplyWorkflowGraphAction, graphActionHTTPRequest(issue, run.ID, user, graphActionRequest{ClientRequestID: uuid.NewString(), ExpectedRevision: run.Revision, Action: workflowgraph.Action{Type: "start", NodeID: "left", Attempt: 1}})).Want(404)
			}
		})
	}
}

func graphFixture() workflowgraph.Graph {
	return workflowgraph.Graph{Version: 1, Entry: "start", Nodes: []workflowgraph.Node{
		{ID: "start", Type: "start", Next: []string{"choice"}},
		{ID: "choice", Type: "condition", Cases: []workflowgraph.Branch{{When: workflowgraph.Predicate{Path: "input.priority", Op: "eq", Value: json.RawMessage(`"high"`)}, Target: "fork"}}, Default: "simple"},
		{ID: "fork", Type: "fork", Next: []string{"left", "right"}},
		{ID: "left", Type: "task", Next: []string{"join"}}, {ID: "right", Type: "task", Next: []string{"join"}},
		{ID: "join", Type: "join", Next: []string{"end"}}, {ID: "simple", Type: "task", Next: []string{"end"}}, {ID: "end", Type: "end"},
	}}
}
func TestWorkflowGraphDefinitionAndRunPersistsForkJoinRetry(t *testing.T) {
	h := graphTestHandler(t)
	wf := createTestWorkflow(t, "Graph "+uuid.NewString(), "in_progress")
	project := createWorkflowTestProject(t, "Graph project")
	setProjectWorkflow(t, project, map[string]any{"workflow_id": wf.ID}).Want(200)
	issue := dbfx.Issue(t, "Graph issue", testutil.Cols{"project_id": project, "status": "todo"})
	graph := graphFixture()
	var stored WorkflowGraphResponse
	save := withURLParam(workflowRequest("PUT", "/api/issue-workflows/"+wf.ID+"/graph", map[string]any{"graph": graph, "expected_version": 0}), "id", wf.ID)
	testutil.Call(t, h.SaveWorkflowGraph, save).Want(200).JSON(&stored)
	if stored.Version != 1 {
		t.Fatal("graph not persisted")
	}
	var run WorkflowGraphRunResponse
	requestID := uuid.NewString()
	start := func(input string) *testutil.Response {
		return testutil.Call(t, h.StartWorkflowGraphRun, withURLParam(workflowRequest("POST", "/api/issues/"+issue+"/workflow-runs", map[string]any{"client_request_id": requestID, "input": json.RawMessage(input)}), "id", issue))
	}
	start(`{"priority":"high"}`).Want(201).JSON(&run)
	var replay WorkflowGraphRunResponse
	start(`{"priority":"high"}`).Want(200).JSON(&replay)
	if replay.ID != run.ID {
		t.Fatal("duplicate run")
	}
	start(`{"priority":"low"}`).Want(409)
	action := func(node, kind string) *testutil.Response {
		request := withURLParam(workflowRequest("POST", "/api/issues/"+issue+"/workflow-runs/"+run.ID+"/actions", map[string]any{"client_request_id": uuid.NewString(), "expected_revision": run.Revision, "action": workflowgraph.Action{NodeID: node, Type: kind, Attempt: run.State.Nodes[node].Attempt}}), "id", issue)
		chi.RouteContext(request.Context()).URLParams.Add("runId", run.ID)
		return testutil.Call(t, h.ApplyWorkflowGraphAction, request)
	}
	action("left", "start").Want(200).JSON(&run)
	action("right", "start").Want(200).JSON(&run)
	if run.State.Nodes["left"].Status != "running" || run.State.Nodes["right"].Status != "running" {
		t.Fatal("parallel states not persisted")
	}
	action("left", "succeed").Want(200).JSON(&run)
	action("right", "fail").Want(200).JSON(&run)
	if run.State.Status != "blocked" || run.State.Nodes["join"].Status != "pending" {
		t.Fatal("failed branch did not block ALL join")
	}
	action("right", "retry").Want(200).JSON(&run)
	if run.State.Nodes["left"].Attempt != 1 || run.State.Nodes["right"].Attempt != 2 {
		t.Fatal("wrong branch retried")
	}
	action("right", "start").Want(200).JSON(&run)
	action("right", "succeed").Want(200).JSON(&run)
	if run.State.Status != "succeeded" {
		t.Fatal("join did not complete")
	}
	var loaded struct {
		Runs []WorkflowGraphRunResponse `json:"runs"`
	}
	testutil.Call(t, h.ListWorkflowGraphRuns, withURLParam(workflowRequest("GET", "/api/issues/"+issue+"/workflow-runs", nil), "id", issue)).Want(200).JSON(&loaded)
	if len(loaded.Runs) != 1 || loaded.Runs[0].State.Status != "succeeded" {
		t.Fatal("run state not restored")
	}
	var count int
	if err := testPool.QueryRow(context.Background(), "SELECT count(*) FROM agent_task_queue WHERE issue_id=$1", issue).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 0 {
		t.Fatal("control flow dispatched agent tasks")
	}
	status, _, _ := issueStatusAndAssignee(t, issue)
	if status != "todo" {
		t.Fatal("graph changed legacy issue status")
	}
	testutil.Call(t, h.DeleteIssue, withURLParam(workflowRequest("DELETE", "/api/issues/"+issue, nil), "id", issue)).Want(204)
	rows, err := h.Queries.ListWorkflowGraphRuns(context.Background(), db.ListWorkflowGraphRunsParams{WorkspaceID: parseUUID(testWorkspaceID), IssueID: parseUUID(issue)})
	if err != nil || len(rows) != 0 {
		t.Fatalf("deleted issue retained graph runs: %d, %v", len(rows), err)
	}
}
