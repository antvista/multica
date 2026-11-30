package handler

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/multica-ai/multica/server/internal/issueworkflow"
	"github.com/multica-ai/multica/server/internal/workflowgraph"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"io"
	"net/http"
	"reflect"
)

type WorkflowGraphResponse struct {
	Version int64                `json:"version"`
	Graph   *workflowgraph.Graph `json:"graph"`
}
type WorkflowGraphRunResponse struct {
	ID           string            `json:"id"`
	IssueID      string            `json:"issue_id"`
	WorkflowID   string            `json:"workflow_id"`
	GraphVersion int64             `json:"graph_version"`
	OwnerID      string            `json:"owner_id"`
	Revision     int64             `json:"revision"`
	State        workflowgraph.Run `json:"state"`
	CreatedAt    string            `json:"created_at"`
}
type graphActionRequest struct {
	ClientRequestID  string               `json:"client_request_id"`
	ExpectedRevision int64                `json:"expected_revision"`
	Action           workflowgraph.Action `json:"action"`
}

func decodeGraphRequest(w http.ResponseWriter, r *http.Request, value any) bool {
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 128*1024))
	decoder.DisallowUnknownFields()
	if decoder.Decode(value) != nil {
		writeError(w, 400, "invalid graph request")
		return false
	}
	var trailing any
	if decoder.Decode(&trailing) != io.EOF {
		writeError(w, 400, "expected one JSON object")
		return false
	}
	return true
}
func (h *Handler) graphWorkflow(w http.ResponseWriter, r *http.Request, write bool) (db.IssueWorkflow, db.Member, bool) {
	var empty db.IssueWorkflow
	var member db.Member
	ws := h.resolveWorkspaceID(r)
	wsID, ok := parseUUIDOrBadRequest(w, ws, "workspace_id")
	if !ok {
		return empty, member, false
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "workflow_id")
	if !ok {
		return empty, member, false
	}
	member, ok = h.requireWorkspaceMember(w, r, ws, "workflow not found")
	if !ok {
		return empty, member, false
	}
	wf, err := h.Queries.GetIssueWorkflow(r.Context(), db.GetIssueWorkflowParams{ID: id, WorkspaceID: wsID})
	if err != nil {
		writeError(w, 404, "workflow not found")
		return empty, member, false
	}
	if write && (isMachineCredentialActor(r) || !canEditIssueWorkflow(member, wf)) {
		writeError(w, 403, "only workflow owners or administrators may edit the graph")
		return empty, member, false
	}
	return wf, member, true
}
func (h *Handler) GetWorkflowGraph(w http.ResponseWriter, r *http.Request) {
	wf, _, ok := h.graphWorkflow(w, r, false)
	if !ok {
		return
	}
	row, err := h.Queries.GetWorkflowGraph(r.Context(), db.GetWorkflowGraphParams{WorkspaceID: wf.WorkspaceID, WorkflowID: wf.ID})
	if errors.Is(err, pgx.ErrNoRows) {
		writeJSON(w, 200, WorkflowGraphResponse{})
		return
	}
	if err != nil {
		writeError(w, 503, "graph storage unavailable; apply workflow graph migrations")
		return
	}
	var graph workflowgraph.Graph
	if json.Unmarshal(row.Definition, &graph) != nil {
		writeError(w, 500, "invalid stored graph")
		return
	}
	writeJSON(w, 200, WorkflowGraphResponse{Version: row.Version, Graph: &graph})
}
func (h *Handler) SaveWorkflowGraph(w http.ResponseWriter, r *http.Request) {
	wf, member, ok := h.graphWorkflow(w, r, true)
	if !ok {
		return
	}
	var req struct {
		Graph           workflowgraph.Graph `json:"graph"`
		ExpectedVersion int64               `json:"expected_version"`
	}
	if !decodeGraphRequest(w, r, &req) {
		return
	}
	if req.ExpectedVersion < 0 {
		writeError(w, 400, "invalid expected version")
		return
	}
	if err := req.Graph.Validate(); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	tx, err := h.TxStarter.Begin(r.Context())
	if err != nil {
		writeError(w, 500, "cannot save graph")
		return
	}
	defer tx.Rollback(r.Context())
	q := h.Queries.WithTx(tx)
	if err := q.LockIssueStatusCatalogShared(r.Context(), wf.WorkspaceID); err != nil {
		writeError(w, 500, "cannot lock workflow")
		return
	}
	// Recheck the definition after acquiring the same lock used by deletion.
	wf, err = q.GetIssueWorkflow(r.Context(), db.GetIssueWorkflowParams{ID: wf.ID, WorkspaceID: wf.WorkspaceID})
	if err != nil {
		writeError(w, 404, "workflow not found")
		return
	}
	member, ok = graphWriteMember(w, r, q, member)
	if !ok {
		return
	}
	if !canEditIssueWorkflow(member, wf) {
		writeError(w, 403, "workflow edit permission changed")
		return
	}
	old, err := q.GetWorkflowGraph(r.Context(), db.GetWorkflowGraphParams{WorkspaceID: wf.WorkspaceID, WorkflowID: wf.ID})
	if err == nil && old.Version != req.ExpectedVersion {
		writeError(w, 409, "graph version changed")
		return
	}
	if errors.Is(err, pgx.ErrNoRows) && req.ExpectedVersion != 0 {
		writeError(w, 409, "graph version changed")
		return
	}
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		writeError(w, 503, "graph storage unavailable")
		return
	}
	body, _ := json.Marshal(req.Graph)
	row, err := q.SaveWorkflowGraph(r.Context(), db.SaveWorkflowGraphParams{WorkspaceID: wf.WorkspaceID, WorkflowID: wf.ID, Definition: body, ExpectedVersion: req.ExpectedVersion})
	if err != nil {
		writeError(w, 409, "graph version changed or storage unavailable")
		return
	}
	if tx.Commit(r.Context()) != nil {
		writeError(w, 500, "cannot save graph")
		return
	}
	writeJSON(w, 200, WorkflowGraphResponse{Version: row.Version, Graph: &req.Graph})
}
func graphWriteMember(w http.ResponseWriter, r *http.Request, q *db.Queries, actor db.Member) (db.Member, bool) {
	member, err := q.LockWorkflowGraphMember(r.Context(), db.LockWorkflowGraphMemberParams{UserID: actor.UserID, WorkspaceID: actor.WorkspaceID})
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, 404, "workspace membership no longer exists")
		return db.Member{}, false
	}
	if err != nil {
		writeError(w, 500, "cannot verify workflow graph permission")
		return db.Member{}, false
	}
	return member, true
}

func graphRunResponse(row db.IssueWorkflowGraphRun) (WorkflowGraphRunResponse, error) {
	response := WorkflowGraphRunResponse{ID: uuidToString(row.ID), IssueID: uuidToString(row.IssueID), WorkflowID: uuidToString(row.WorkflowID), GraphVersion: row.GraphVersion, OwnerID: uuidToString(row.OwnerID), Revision: row.Revision, CreatedAt: timestampToString(row.CreatedAt)}
	err := json.Unmarshal(row.State, &response.State)
	return response, err
}
func (h *Handler) graphRunIssue(w http.ResponseWriter, r *http.Request, write bool) (db.Issue, db.Member, bool) {
	issue, ok := h.loadReviewIssue(w, r)
	if !ok {
		return db.Issue{}, db.Member{}, false
	}
	member, ok := h.requireWorkspaceMember(w, r, uuidToString(issue.WorkspaceID), "issue not found")
	if write && isMachineCredentialActor(r) {
		writeError(w, 403, "workflow graph actions require a human operator")
		return issue, member, false
	}
	return issue, member, ok
}
func (h *Handler) ListWorkflowGraphRuns(w http.ResponseWriter, r *http.Request) {
	issue, _, ok := h.graphRunIssue(w, r, false)
	if !ok {
		return
	}
	rows, err := h.Queries.ListWorkflowGraphRuns(r.Context(), db.ListWorkflowGraphRunsParams{WorkspaceID: issue.WorkspaceID, IssueID: issue.ID})
	if err != nil {
		writeError(w, 503, "graph storage unavailable")
		return
	}
	runs := make([]WorkflowGraphRunResponse, 0, len(rows))
	for _, row := range rows {
		response, err := graphRunResponse(row)
		if err != nil {
			writeError(w, 500, "invalid run snapshot")
			return
		}
		runs = append(runs, response)
	}
	writeJSON(w, 200, map[string]any{"runs": runs})
}
func sameJSON(a, b json.RawMessage) bool {
	var x, y any
	if json.Unmarshal(a, &x) != nil || json.Unmarshal(b, &y) != nil {
		return false
	}
	return reflect.DeepEqual(x, y)
}
func (h *Handler) StartWorkflowGraphRun(w http.ResponseWriter, r *http.Request) {
	issue, member, ok := h.graphRunIssue(w, r, true)
	if !ok {
		return
	}
	var req struct {
		ClientRequestID string          `json:"client_request_id"`
		Input           json.RawMessage `json:"input"`
	}
	if !decodeGraphRequest(w, r, &req) {
		return
	}
	requestID, ok := parseUUIDOrBadRequest(w, req.ClientRequestID, "client_request_id")
	if !ok {
		return
	}
	if len(req.Input) == 0 {
		req.Input = json.RawMessage(`{}`)
	}
	old, err := h.Queries.GetWorkflowGraphRunByRequest(r.Context(), db.GetWorkflowGraphRunByRequestParams{WorkspaceID: issue.WorkspaceID, IssueID: issue.ID, ClientRequestID: requestID})
	if err == nil {
		response, e := graphRunResponse(old)
		if e != nil {
			writeError(w, 500, "invalid run")
			return
		}
		if old.OwnerID != member.UserID || !sameJSON(response.State.Input, req.Input) {
			writeError(w, 409, "request ID used with different input")
			return
		}
		writeJSON(w, 200, response)
		return
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		writeError(w, 503, "graph storage unavailable")
		return
	}
	tx, err := h.TxStarter.Begin(r.Context())
	if err != nil {
		writeError(w, 500, "cannot start graph")
		return
	}
	defer tx.Rollback(r.Context())
	q := h.Queries.WithTx(tx)
	// Lock the existing issue row: concurrent starts and issue deletion serialize.
	locked, err := q.LockIssueForDescriptionUpdate(r.Context(), db.LockIssueForDescriptionUpdateParams{ID: issue.ID, WorkspaceID: issue.WorkspaceID})
	if err != nil {
		writeError(w, 404, "issue no longer exists")
		return
	}
	member, ok = graphWriteMember(w, r, q, member)
	if !ok {
		return
	}
	old, err = q.GetWorkflowGraphRunByRequest(r.Context(), db.GetWorkflowGraphRunByRequestParams{WorkspaceID: issue.WorkspaceID, IssueID: issue.ID, ClientRequestID: requestID})
	if err == nil {
		response, e := graphRunResponse(old)
		if e != nil {
			writeError(w, 500, "invalid run snapshot")
			return
		}
		if old.OwnerID != member.UserID || !sameJSON(response.State.Input, req.Input) {
			writeError(w, 409, "request ID used with different input")
			return
		}
		writeJSON(w, 200, response)
		return
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		writeError(w, 503, "graph storage unavailable")
		return
	}
	if _, err := q.GetActiveWorkflowGraphRun(r.Context(), db.GetActiveWorkflowGraphRunParams{WorkspaceID: issue.WorkspaceID, IssueID: issue.ID}); err == nil {
		writeError(w, 409, "an active graph run already exists")
		return
	} else if !errors.Is(err, pgx.ErrNoRows) {
		writeError(w, 503, "graph storage unavailable")
		return
	}
	def, _, err := issueworkflow.ForProject(r.Context(), q, locked.WorkspaceID, locked.ProjectID)
	if err != nil || def == nil {
		writeError(w, 400, "project workflow unavailable")
		return
	}
	graphRow, err := q.GetWorkflowGraph(r.Context(), db.GetWorkflowGraphParams{WorkspaceID: issue.WorkspaceID, WorkflowID: def.ID})
	if err != nil {
		writeError(w, 409, "configure a graph on the project's workflow before starting")
		return
	}
	var graph workflowgraph.Graph
	if json.Unmarshal(graphRow.Definition, &graph) != nil {
		writeError(w, 500, "invalid graph")
		return
	}
	run, err := workflowgraph.Start(graph, req.Input)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	state, _ := json.Marshal(run)
	row, err := q.CreateWorkflowGraphRun(r.Context(), db.CreateWorkflowGraphRunParams{ID: parseUUID(uuid.NewString()), WorkspaceID: issue.WorkspaceID, IssueID: issue.ID, WorkflowID: graphRow.WorkflowID, GraphVersion: graphRow.Version, OwnerID: member.UserID, ClientRequestID: requestID, Column8: state})
	if err != nil {
		writeError(w, 409, "an active run or this request already exists; refresh runs")
		return
	}
	if tx.Commit(r.Context()) != nil {
		writeError(w, 500, "cannot start graph")
		return
	}
	response, err := graphRunResponse(row)
	if err != nil {
		writeError(w, 500, "invalid run snapshot")
		return
	}
	writeJSON(w, 201, response)
}
func (h *Handler) ApplyWorkflowGraphAction(w http.ResponseWriter, r *http.Request) {
	issue, member, ok := h.graphRunIssue(w, r, true)
	if !ok {
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "runId"), "run_id")
	if !ok {
		return
	}
	var req graphActionRequest
	if !decodeGraphRequest(w, r, &req) {
		return
	}
	if _, ok := parseUUIDOrBadRequest(w, req.ClientRequestID, "client_request_id"); !ok {
		return
	}
	if req.ExpectedRevision < 1 {
		writeError(w, 400, "expected revision required")
		return
	}
	tx, err := h.TxStarter.Begin(r.Context())
	if err != nil {
		writeError(w, 500, "cannot apply graph action")
		return
	}
	defer tx.Rollback(r.Context())
	q := h.Queries.WithTx(tx)
	row, err := q.LockWorkflowGraphRun(r.Context(), db.LockWorkflowGraphRunParams{WorkspaceID: issue.WorkspaceID, IssueID: issue.ID, ID: id})
	if err != nil {
		writeError(w, 404, "run not found")
		return
	}
	member, ok = graphWriteMember(w, r, q, member)
	if !ok {
		return
	}
	if row.OwnerID != member.UserID && !isWorkspaceAdmin(member) {
		writeError(w, 403, "only the run owner or administrator may advance this graph")
		return
	}
	body, _ := json.Marshal(req)
	digest := sha256.Sum256(append(body, member.UserID.Bytes[:]...))
	hash := hex.EncodeToString(digest[:])
	requests := map[string]string{}
	if json.Unmarshal(row.Requests, &requests) != nil {
		writeError(w, 500, "invalid action journal")
		return
	}
	response, err := graphRunResponse(row)
	if err != nil {
		writeError(w, 500, "invalid run snapshot")
		return
	}
	if prior, exists := requests[req.ClientRequestID]; exists {
		if prior != hash {
			writeError(w, 409, "request ID used with different action")
			return
		}
		writeJSON(w, 200, response)
		return
	}
	if len(requests) >= 1000 {
		writeError(w, 409, "run action limit reached")
		return
	}
	if row.Revision != req.ExpectedRevision {
		writeError(w, 409, "run revision changed; refresh before acting")
		return
	}
	if err := response.State.Apply(req.Action); err != nil {
		writeError(w, 409, err.Error())
		return
	}
	requests[req.ClientRequestID] = hash
	state, _ := json.Marshal(response.State)
	journal, _ := json.Marshal(requests)
	row, err = q.UpdateWorkflowGraphRun(r.Context(), db.UpdateWorkflowGraphRunParams{WorkspaceID: issue.WorkspaceID, IssueID: issue.ID, ID: id, Column4: state, Column5: journal})
	if err != nil || tx.Commit(r.Context()) != nil {
		writeError(w, 500, "cannot apply graph action")
		return
	}
	response, err = graphRunResponse(row)
	if err != nil {
		writeError(w, 500, "invalid run snapshot")
		return
	}
	writeJSON(w, 200, response)
}
