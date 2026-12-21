-- Immutable evidence and review decisions for a workspace issue. The handler
-- owns membership and version validation; these queries keep every read
-- workspace-scoped and every write idempotent by the caller's request ID.

-- name: ArchiveIssueEvidenceReviewInbox :many
UPDATE inbox_item SET archived = true
WHERE workspace_id = sqlc.arg('workspace_id')::uuid
  AND issue_id = sqlc.arg('issue_id')::uuid
  AND type = 'review_requested'
  AND details->>'evidence_id' = sqlc.arg('evidence_id')::text
  AND archived = false
RETURNING *;

-- name: CreateIssueEvidence :one
INSERT INTO issue_evidence (
    workspace_id, issue_id, issue_revision, kind, source, reference, version,
    collected_at, reviewer_id, actor_id, client_request_id, request_payload, target_branch
)
VALUES (
    sqlc.arg('workspace_id')::uuid,
    sqlc.arg('issue_id')::uuid,
    sqlc.arg('issue_revision')::bigint,
    sqlc.arg('kind')::text,
    sqlc.arg('source')::text,
    sqlc.arg('reference')::text,
    sqlc.arg('version')::text,
    sqlc.arg('collected_at')::timestamptz,
    sqlc.arg('reviewer_id')::uuid,
    sqlc.arg('actor_id')::uuid,
    sqlc.arg('client_request_id')::uuid,
    sqlc.arg('request_payload')::jsonb,
    sqlc.narg('target_branch')::text
)
RETURNING *;

-- name: CreateIssueReviewDecision :one
INSERT INTO issue_review_decision (
    workspace_id, issue_id, evidence_id, issue_revision, version, actor_id,
    conclusion, reason, client_request_id, request_payload
)
VALUES (
    sqlc.arg('workspace_id')::uuid,
    sqlc.arg('issue_id')::uuid,
    sqlc.arg('evidence_id')::uuid,
    sqlc.arg('issue_revision')::bigint,
    sqlc.arg('version')::text,
    sqlc.arg('actor_id')::uuid,
    sqlc.arg('conclusion')::text,
    sqlc.arg('reason')::text,
    sqlc.arg('client_request_id')::uuid,
    sqlc.arg('request_payload')::jsonb
)
RETURNING *;

-- name: GetIssueEvidence :one
SELECT * FROM issue_evidence
WHERE workspace_id = sqlc.arg('workspace_id')::uuid
  AND issue_id = sqlc.arg('issue_id')::uuid
  AND id = sqlc.arg('id')::uuid;

-- name: GetIssueEvidenceByRequest :one
SELECT * FROM issue_evidence
WHERE workspace_id = sqlc.arg('workspace_id')::uuid
  AND issue_id = sqlc.arg('issue_id')::uuid
  AND actor_id = sqlc.arg('actor_id')::uuid
  AND client_request_id = sqlc.arg('client_request_id')::uuid;

-- name: GetIssueReviewByRequest :one
SELECT * FROM issue_review_decision
WHERE workspace_id = sqlc.arg('workspace_id')::uuid
  AND issue_id = sqlc.arg('issue_id')::uuid
  AND actor_id = sqlc.arg('actor_id')::uuid
  AND client_request_id = sqlc.arg('client_request_id')::uuid;

-- name: HasIssueReviewDecision :one
SELECT EXISTS (
    SELECT 1 FROM issue_review_decision
    WHERE workspace_id = sqlc.arg('workspace_id')::uuid
      AND evidence_id = sqlc.arg('evidence_id')::uuid
) AS has_decision;

-- name: IsIssueEvidenceCurrent :one
SELECT NOT EXISTS (
    SELECT 1 FROM issue_evidence
    WHERE workspace_id = sqlc.arg('workspace_id')::uuid
      AND issue_id = sqlc.arg('issue_id')::uuid
      AND reference = sqlc.arg('reference')::text
      AND sequence > sqlc.arg('sequence')::bigint
) AS is_current;

-- name: ListIssueEvidence :many
SELECT * FROM issue_evidence
WHERE workspace_id = sqlc.arg('workspace_id')::uuid
  AND issue_id = sqlc.arg('issue_id')::uuid
ORDER BY sequence DESC;

-- name: ListIssueReviewDecisions :many
SELECT * FROM issue_review_decision
WHERE workspace_id = sqlc.arg('workspace_id')::uuid
  AND issue_id = sqlc.arg('issue_id')::uuid
ORDER BY created_at DESC, id DESC;

-- name: LockIssueReviewPullRequest :one
SELECT pr.head_sha, pr.state, pr.base_ref
FROM github_pull_request pr
JOIN issue_pull_request link ON link.pull_request_id = pr.id
WHERE pr.workspace_id = sqlc.arg('workspace_id')::uuid
  AND link.issue_id = sqlc.arg('issue_id')::uuid
  AND pr.html_url = sqlc.arg('reference')::text
FOR SHARE OF pr, link;

-- name: LockIssueForReview :one
SELECT * FROM issue
WHERE id = sqlc.arg('id')::uuid
  AND workspace_id = sqlc.arg('workspace_id')::uuid
FOR UPDATE;
