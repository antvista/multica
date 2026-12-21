package handler

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

type CreateIssueEvidenceRequest struct {
	IssueRevision   *int64    `json:"issue_revision"`
	Kind            string    `json:"kind"`
	Source          string    `json:"source"`
	Reference       string    `json:"reference"`
	Version         string    `json:"version"`
	TargetBranch    string    `json:"target_branch,omitempty"`
	CollectedAt     time.Time `json:"collected_at"`
	ReviewerID      string    `json:"reviewer_id"`
	ClientRequestID string    `json:"client_request_id"`
}

type CreateIssueReviewDecisionRequest struct {
	EvidenceID      string `json:"evidence_id"`
	IssueRevision   *int64 `json:"issue_revision"`
	Version         string `json:"version"`
	Conclusion      string `json:"conclusion"`
	Reason          string `json:"reason"`
	ClientRequestID string `json:"client_request_id"`
}

func reviewTextValid(s string, max int) bool {
	return strings.TrimSpace(s) != "" && utf8.RuneCountInString(s) <= max
}

func decodeReviewRequest(w http.ResponseWriter, r *http.Request, dest any) bool {
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32*1024))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(dest); err != nil {
		writeError(w, 400, "invalid request body")
		return false
	}
	var trailing any
	if err := decoder.Decode(&trailing); err != io.EOF {
		writeError(w, 400, "request body must contain one JSON object")
		return false
	}
	return true
}

func (h *Handler) loadReviewIssue(w http.ResponseWriter, r *http.Request) (db.Issue, bool) {
	issue, ok := h.loadIssueForUser(w, r, chi.URLParam(r, "id"))
	if !ok {
		return db.Issue{}, false
	}
	_, ok = h.requireWorkspaceMember(w, r, uuidToString(issue.WorkspaceID), "issue not found")
	return issue, ok
}

func evidenceResponse(e db.IssueEvidence) map[string]any {
	return map[string]any{"id": uuidToString(e.ID), "sequence": e.Sequence, "workspace_id": uuidToString(e.WorkspaceID), "issue_id": uuidToString(e.IssueID), "issue_revision": e.IssueRevision, "kind": e.Kind, "source": e.Source, "reference": e.Reference, "version": e.Version, "target_branch": textToPtr(e.TargetBranch), "collected_at": e.CollectedAt.Time, "reviewer_id": uuidToString(e.ReviewerID), "actor_id": uuidToString(e.ActorID), "client_request_id": uuidToString(e.ClientRequestID), "created_at": e.CreatedAt.Time}
}

func reviewDecisionResponse(d db.IssueReviewDecision) map[string]any {
	return map[string]any{"id": uuidToString(d.ID), "workspace_id": uuidToString(d.WorkspaceID), "issue_id": uuidToString(d.IssueID), "evidence_id": uuidToString(d.EvidenceID), "issue_revision": d.IssueRevision, "version": d.Version, "actor_id": uuidToString(d.ActorID), "conclusion": d.Conclusion, "reason": d.Reason, "client_request_id": uuidToString(d.ClientRequestID), "created_at": d.CreatedAt.Time}
}

func sameReviewPayload(a, b []byte) bool {
	canonical := func(raw []byte) ([]byte, error) {
		decoder := json.NewDecoder(bytes.NewReader(raw))
		decoder.UseNumber()
		var value any
		if err := decoder.Decode(&value); err != nil {
			return nil, err
		}
		return json.Marshal(value)
	}
	left, err := canonical(a)
	if err != nil {
		return false
	}
	right, err := canonical(b)
	return err == nil && bytes.Equal(left, right)
}

func (h *Handler) ListIssueEvidence(w http.ResponseWriter, r *http.Request) {
	issue, ok := h.loadReviewIssue(w, r)
	if !ok {
		return
	}
	rows, err := h.Queries.ListIssueEvidence(r.Context(), db.ListIssueEvidenceParams{WorkspaceID: issue.WorkspaceID, IssueID: issue.ID})
	if err != nil {
		writeError(w, 500, "failed to load evidence")
		return
	}
	result := make([]map[string]any, 0, len(rows))
	for _, row := range rows {
		result = append(result, evidenceResponse(row))
	}
	writeJSON(w, 200, map[string]any{"evidence": result})
}

func (h *Handler) ListIssueReviewDecisions(w http.ResponseWriter, r *http.Request) {
	issue, ok := h.loadReviewIssue(w, r)
	if !ok {
		return
	}
	rows, err := h.Queries.ListIssueReviewDecisions(r.Context(), db.ListIssueReviewDecisionsParams{WorkspaceID: issue.WorkspaceID, IssueID: issue.ID})
	if err != nil {
		writeError(w, 500, "failed to load review decisions")
		return
	}
	result := make([]map[string]any, 0, len(rows))
	for _, row := range rows {
		result = append(result, reviewDecisionResponse(row))
	}
	writeJSON(w, 200, map[string]any{"decisions": result})
}

func (h *Handler) CreateIssueEvidence(w http.ResponseWriter, r *http.Request) {
	issue, ok := h.loadReviewIssue(w, r)
	if !ok {
		return
	}
	var req CreateIssueEvidenceRequest
	if !decodeReviewRequest(w, r, &req) {
		return
	}
	if req.IssueRevision == nil || *req.IssueRevision < 0 || !reviewTextValid(req.Kind, 64) || !reviewTextValid(req.Source, 128) || !reviewTextValid(req.Reference, 2048) || !reviewTextValid(req.Version, 256) || req.CollectedAt.IsZero() {
		writeError(w, 400, "evidence requires a revision, kind, source, reference, version and collection time")
		return
	}
	reviewer, ok := parseUUIDOrBadRequest(w, req.ReviewerID, "reviewer_id")
	if !ok {
		return
	}
	requestID, ok := parseUUIDOrBadRequest(w, req.ClientRequestID, "client_request_id")
	if !ok {
		return
	}
	actorType, actorID := h.resolveActor(r, requestUserID(r), uuidToString(issue.WorkspaceID))
	actor, ok := parseUUIDOrBadRequest(w, actorID, "actor_id")
	if !ok {
		return
	}
	req.ReviewerID = uuidToString(reviewer)
	req.ClientRequestID = uuidToString(requestID)
	req.CollectedAt = req.CollectedAt.UTC()
	payload, _ := json.Marshal(req)
	tx, err := h.TxStarter.Begin(r.Context())
	if err != nil {
		writeError(w, 500, "failed to start evidence transaction")
		return
	}
	defer tx.Rollback(r.Context())
	q := h.Queries.WithTx(tx)
	current, err := q.LockIssueForReview(r.Context(), db.LockIssueForReviewParams{ID: issue.ID, WorkspaceID: issue.WorkspaceID})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, 404, "issue not found")
		} else {
			writeError(w, 500, "failed to lock issue for review")
		}
		return
	}
	existing, err := q.GetIssueEvidenceByRequest(r.Context(), db.GetIssueEvidenceByRequestParams{WorkspaceID: issue.WorkspaceID, IssueID: issue.ID, ActorID: actor, ClientRequestID: requestID})
	if err == nil {
		if !sameReviewPayload(existing.RequestPayload, payload) {
			writeError(w, 409, "request ID was already used with different evidence")
			return
		}
		writeJSON(w, 200, evidenceResponse(existing))
		return
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		writeError(w, 500, "failed to check evidence request")
		return
	}
	if current.Revision != *req.IssueRevision {
		writeError(w, 409, "issue revision has changed")
		return
	}
	if !validateReviewPullRequest(w, r, q, issue, req.Kind, req.Source, req.Reference, req.Version, req.TargetBranch) {
		return
	}
	if _, err := q.GetMemberByUserAndWorkspace(r.Context(), db.GetMemberByUserAndWorkspaceParams{UserID: reviewer, WorkspaceID: issue.WorkspaceID}); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, 400, "reviewer must be a workspace member")
		} else {
			writeError(w, 500, "failed to check reviewer membership")
		}
		return
	}
	evidence, err := q.CreateIssueEvidence(r.Context(), db.CreateIssueEvidenceParams{WorkspaceID: issue.WorkspaceID, IssueID: issue.ID, IssueRevision: *req.IssueRevision, Kind: req.Kind, Source: req.Source, Reference: req.Reference, Version: req.Version, TargetBranch: ptrToText(strPtrOrNil(req.TargetBranch)), CollectedAt: pgtype.Timestamptz{Time: req.CollectedAt, Valid: true}, ReviewerID: reviewer, ActorID: actor, ClientRequestID: requestID, RequestPayload: payload})
	if err != nil {
		writeError(w, 500, "failed to save evidence")
		return
	}
	previous, err := q.ListIssueEvidence(r.Context(), db.ListIssueEvidenceParams{WorkspaceID: issue.WorkspaceID, IssueID: issue.ID})
	if err != nil {
		writeError(w, 500, "failed to check previous evidence")
		return
	}
	var archived []db.InboxItem
	for _, old := range previous {
		if old.ID == evidence.ID || (old.Reference != evidence.Reference && old.IssueRevision == current.Revision) {
			continue
		}
		items, err := q.ArchiveIssueEvidenceReviewInbox(r.Context(), db.ArchiveIssueEvidenceReviewInboxParams{WorkspaceID: issue.WorkspaceID, IssueID: issue.ID, EvidenceID: uuidToString(old.ID)})
		if err != nil {
			writeError(w, 500, "failed to archive superseded review notifications")
			return
		}
		archived = append(archived, items...)
	}
	details, _ := json.Marshal(map[string]any{"evidence_id": uuidToString(evidence.ID), "version": evidence.Version, "issue_revision": evidence.IssueRevision})
	item, err := q.CreateInboxItem(r.Context(), db.CreateInboxItemParams{
		WorkspaceID: issue.WorkspaceID, RecipientType: "member", RecipientID: reviewer,
		Type: "review_requested", Severity: "attention", IssueID: issue.ID,
		Title: current.Title, Body: pgtype.Text{String: evidence.Source + " · " + evidence.Version, Valid: true},
		ActorType: pgtype.Text{String: actorType, Valid: true}, ActorID: actor, Details: details,
	})
	if err != nil {
		writeError(w, 500, "failed to create review notification")
		return
	}
	if err := tx.Commit(r.Context()); err != nil {
		writeError(w, 500, "failed to commit evidence")
		return
	}
	h.publishReviewInboxArchived(archived, actorType, actorID)
	h.publish(protocol.EventInboxNew, uuidToString(issue.WorkspaceID), actorType, actorID, map[string]any{"item": inboxToResponse(item)})
	writeJSON(w, http.StatusCreated, evidenceResponse(evidence))
}

func (h *Handler) CreateIssueReviewDecision(w http.ResponseWriter, r *http.Request) {
	if isMachineCredentialActor(r) {
		writeError(w, 403, "review decisions require a human actor")
		return
	}
	issue, ok := h.loadReviewIssue(w, r)
	if !ok {
		return
	}
	var req CreateIssueReviewDecisionRequest
	if !decodeReviewRequest(w, r, &req) {
		return
	}
	if req.IssueRevision == nil || *req.IssueRevision < 0 || !reviewTextValid(req.Version, 256) || !reviewTextValid(req.Reason, 4000) {
		writeError(w, 400, "review requires a revision, version and reason")
		return
	}
	switch req.Conclusion {
	case "confirmed", "partially_confirmed", "evidence_insufficient":
	default:
		writeError(w, 400, "invalid review conclusion")
		return
	}
	evidenceID, ok := parseUUIDOrBadRequest(w, req.EvidenceID, "evidence_id")
	if !ok {
		return
	}
	requestID, ok := parseUUIDOrBadRequest(w, req.ClientRequestID, "client_request_id")
	if !ok {
		return
	}
	actor, ok := parseUUIDOrBadRequest(w, requestUserID(r), "actor_id")
	if !ok {
		return
	}
	req.EvidenceID = uuidToString(evidenceID)
	req.ClientRequestID = uuidToString(requestID)
	payload, _ := json.Marshal(req)
	tx, err := h.TxStarter.Begin(r.Context())
	if err != nil {
		writeError(w, 500, "failed to start review transaction")
		return
	}
	defer tx.Rollback(r.Context())
	q := h.Queries.WithTx(tx)
	current, err := q.LockIssueForReview(r.Context(), db.LockIssueForReviewParams{ID: issue.ID, WorkspaceID: issue.WorkspaceID})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, 404, "issue not found")
		} else {
			writeError(w, 500, "failed to lock issue for review")
		}
		return
	}
	existing, err := q.GetIssueReviewByRequest(r.Context(), db.GetIssueReviewByRequestParams{WorkspaceID: issue.WorkspaceID, IssueID: issue.ID, ActorID: actor, ClientRequestID: requestID})
	if err == nil {
		if !sameReviewPayload(existing.RequestPayload, payload) {
			writeError(w, 409, "request ID was already used with a different decision")
			return
		}
		writeJSON(w, 200, reviewDecisionResponse(existing))
		return
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		writeError(w, 500, "failed to check review request")
		return
	}
	evidence, err := q.GetIssueEvidence(r.Context(), db.GetIssueEvidenceParams{WorkspaceID: issue.WorkspaceID, IssueID: issue.ID, ID: evidenceID})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, 404, "evidence not found")
		} else {
			writeError(w, 500, "failed to load reviewed evidence")
		}
		return
	}
	if evidence.ReviewerID != actor {
		writeError(w, 403, "only the designated reviewer may decide")
		return
	}
	if current.Revision != *req.IssueRevision || evidence.IssueRevision != *req.IssueRevision || evidence.Version != req.Version {
		writeError(w, 409, "reviewed revision or version has changed")
		return
	}
	if !validateReviewPullRequest(w, r, q, issue, evidence.Kind, evidence.Source, evidence.Reference, evidence.Version, evidence.TargetBranch.String) {
		return
	}
	currentEvidence, err := q.IsIssueEvidenceCurrent(r.Context(), db.IsIssueEvidenceCurrentParams{WorkspaceID: issue.WorkspaceID, IssueID: issue.ID, Reference: evidence.Reference, Sequence: evidence.Sequence})
	if err != nil {
		writeError(w, 500, "failed to check evidence version")
		return
	}
	if !currentEvidence {
		writeError(w, 409, "evidence has been superseded")
		return
	}
	decided, err := q.HasIssueReviewDecision(r.Context(), db.HasIssueReviewDecisionParams{WorkspaceID: issue.WorkspaceID, EvidenceID: evidence.ID})
	if err != nil {
		writeError(w, 500, "failed to check review decision")
		return
	}
	if decided {
		writeError(w, 409, "evidence already has a review decision")
		return
	}
	decision, err := q.CreateIssueReviewDecision(r.Context(), db.CreateIssueReviewDecisionParams{WorkspaceID: issue.WorkspaceID, IssueID: issue.ID, EvidenceID: evidence.ID, IssueRevision: *req.IssueRevision, Version: req.Version, ActorID: actor, Conclusion: req.Conclusion, Reason: req.Reason, ClientRequestID: requestID, RequestPayload: payload})
	if err != nil {
		writeError(w, 500, "failed to save review decision")
		return
	}
	archived, err := q.ArchiveIssueEvidenceReviewInbox(r.Context(), db.ArchiveIssueEvidenceReviewInboxParams{WorkspaceID: issue.WorkspaceID, IssueID: issue.ID, EvidenceID: uuidToString(evidence.ID)})
	if err != nil {
		writeError(w, 500, "failed to archive review notification")
		return
	}
	if err := tx.Commit(r.Context()); err != nil {
		writeError(w, 500, "failed to commit review decision")
		return
	}
	h.publishReviewInboxArchived(archived, "member", requestUserID(r))
	writeJSON(w, http.StatusCreated, reviewDecisionResponse(decision))
}

func validateReviewPullRequest(w http.ResponseWriter, r *http.Request, queries *db.Queries, issue db.Issue, kind, source, reference, version, targetBranch string) bool {
	if kind != "pull_request" {
		return true
	}
	if !reviewTextValid(targetBranch, 256) {
		writeError(w, http.StatusBadRequest, "pull request evidence requires a target branch; submit fresh evidence")
		return false
	}
	if source != "github" {
		writeError(w, http.StatusBadRequest, "pull request evidence requires the supported github source")
		return false
	}
	pr, err := queries.LockIssueReviewPullRequest(r.Context(), db.LockIssueReviewPullRequestParams{
		WorkspaceID: issue.WorkspaceID, IssueID: issue.ID, Reference: reference,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusBadRequest, "pull request must be linked to this issue in this workspace")
		} else {
			writeError(w, http.StatusInternalServerError, "failed to validate pull request evidence")
		}
		return false
	}
	if !pr.BaseRef.Valid || pr.BaseRef.String == "" || pr.BaseRef.String != targetBranch || pr.HeadSha == "" || pr.HeadSha != version || (pr.State != "open" && pr.State != "draft") {
		writeError(w, http.StatusConflict, "pull request head or review state has changed")
		return false
	}
	return true
}

func (h *Handler) publishReviewInboxArchived(items []db.InboxItem, actorType, actorID string) {
	for _, item := range items {
		h.publish(protocol.EventInboxArchived, uuidToString(item.WorkspaceID), actorType, actorID, map[string]any{
			"item_id": uuidToString(item.ID), "issue_id": uuidToPtr(item.IssueID), "recipient_id": uuidToString(item.RecipientID),
		})
	}
}
