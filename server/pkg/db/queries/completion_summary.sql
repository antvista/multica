-- name: GetCompletionSummaryInstallation :one
SELECT id, channel_type, status FROM channel_installation
WHERE workspace_id = $1 AND agent_id = $2 AND id = $3;

-- name: GetAgentCompletionSummary :one
SELECT workspace_id, agent_id, enabled, target_id, enabled_at, updated_at, installation_id
FROM agent_completion_summary WHERE workspace_id = $1 AND agent_id = $2 AND installation_id = $3;

-- name: ListEnabledAgentCompletionSummaries :many
SELECT workspace_id, agent_id, enabled, target_id, enabled_at, updated_at, installation_id
FROM agent_completion_summary WHERE workspace_id = $1 AND agent_id = $2 AND enabled
ORDER BY updated_at LIMIT 100;

-- name: PutAgentCompletionSummary :one
INSERT INTO agent_completion_summary (workspace_id, agent_id, installation_id, enabled, target_id, enabled_at)
VALUES ($1, $2, $3, $4, $5, CASE WHEN $4::boolean THEN now() END)
ON CONFLICT (workspace_id, agent_id, installation_id) DO UPDATE SET
    enabled = EXCLUDED.enabled, target_id = EXCLUDED.target_id,
    enabled_at = CASE WHEN EXCLUDED.enabled AND agent_completion_summary.enabled AND agent_completion_summary.target_id = EXCLUDED.target_id THEN agent_completion_summary.enabled_at ELSE EXCLUDED.enabled_at END,
    updated_at = now()
RETURNING workspace_id, agent_id, enabled, target_id, enabled_at, updated_at, installation_id;

-- name: ListCompletionSummaryTargets :many
SELECT b.chat_session_id, b.installation_id, b.channel_type, b.channel_chat_id, b.chat_type, b.config, c.title
FROM channel_chat_session_binding b
JOIN channel_installation i ON i.id = b.installation_id AND i.channel_type = b.channel_type
JOIN chat_session c ON c.id = b.chat_session_id
JOIN agent a ON a.id = i.agent_id AND a.workspace_id = i.workspace_id
WHERE i.workspace_id = $1 AND i.agent_id = $2 AND i.status = 'active'
AND (i.id = sqlc.narg('installation_id')::uuid OR (
    sqlc.narg('installation_id')::uuid IS NULL AND EXISTS (
        SELECT 1 FROM agent_completion_summary s
        WHERE s.workspace_id = i.workspace_id AND s.agent_id = i.agent_id
        AND s.installation_id = i.id AND s.target_id = b.chat_session_id AND s.enabled
    )
))
AND c.workspace_id = i.workspace_id AND c.agent_id = i.agent_id
AND c.status != 'archived' AND b.retired_at IS NULL AND a.archived_at IS NULL
ORDER BY b.created_at LIMIT 100;

-- name: EnqueueCompletionSummary :exec
INSERT INTO completion_summary_delivery (workspace_id, agent_id, issue_id, issue_revision, issue_identifier, title, rendered_markdown, target_id, installation_id)
SELECT $1,$2,$3,$4,$5,$6,$7,t.target_id,t.installation_id
FROM jsonb_to_recordset(sqlc.arg('targets')::jsonb) AS t(target_id uuid, installation_id uuid)
ON CONFLICT (issue_id, issue_revision, agent_id, target_id, installation_id) DO NOTHING;

-- name: GetLatestCompletionSummaryDelivery :one
SELECT id, workspace_id, agent_id, issue_id, issue_revision, issue_identifier, target_id, installation_id, title, rendered_markdown, status, attempts, last_error, upstream_message_id, delivered_at, created_at, updated_at
FROM completion_summary_delivery WHERE workspace_id = $1 AND agent_id = $2 AND installation_id = $3 ORDER BY created_at DESC, id DESC LIMIT 1;

-- name: ClaimCompletionSummaryDelivery :one
WITH candidate AS (SELECT id FROM completion_summary_delivery WHERE status = 'pending' ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1)
UPDATE completion_summary_delivery d SET status = 'sending', attempts = attempts + 1, updated_at = now()
FROM candidate WHERE d.id = candidate.id
RETURNING d.id, d.workspace_id, d.agent_id, d.issue_id, d.issue_revision, d.issue_identifier, d.target_id, d.installation_id, d.title, d.rendered_markdown, d.status, d.attempts, d.last_error, d.upstream_message_id, d.delivered_at, d.created_at, d.updated_at;

-- name: FinishCompletionSummaryDelivery :exec
UPDATE completion_summary_delivery SET status = $2, last_error = $3, upstream_message_id = $4,
    delivered_at = CASE WHEN $2::text = 'sent' THEN now() END, updated_at = now() WHERE id = $1 AND status = 'sending';

-- name: CancelPendingCompletionSummaries :exec
UPDATE completion_summary_delivery SET status = 'cancelled', last_error = 'configuration changed', updated_at = now()
WHERE workspace_id = $1 AND agent_id = $2 AND installation_id = $3 AND status = 'pending';

-- name: RetryCompletionSummaryDelivery :execrows
UPDATE completion_summary_delivery SET status = 'pending', last_error = NULL, updated_at = now()
WHERE id = $1 AND workspace_id = $2 AND agent_id = $3 AND installation_id = $4 AND status = 'failed';

-- name: FailStaleCompletionSummaryDeliveries :exec
UPDATE completion_summary_delivery SET status = 'failed', last_error = 'delivery outcome unknown; retry may duplicate a message', updated_at = now()
WHERE status = 'sending' AND updated_at < now() - interval '5 minutes';

-- name: GetCompletionSummaryResult :one
SELECT COALESCE(
    (SELECT COALESCE(t.result->>'summary', t.result->>'output', t.result->>'result') FROM agent_task_queue t WHERE t.issue_id = $1 AND t.agent_id = $2 AND t.status = 'completed' AND t.result IS NOT NULL ORDER BY t.completed_at DESC NULLS LAST LIMIT 1),
    (SELECT c.content FROM comment c WHERE c.issue_id = $1 AND c.workspace_id = $3 AND c.author_type = 'agent' AND c.deleted_at IS NULL ORDER BY c.created_at DESC LIMIT 1), '')::text AS result;

-- name: GetCompletionSummaryContext :one
SELECT p.title AS project_name, parent.number AS parent_number,
       (SELECT count(*)::int FROM issue child WHERE child.workspace_id = i.workspace_id AND child.parent_issue_id = i.id) AS children_total,
       (SELECT count(*)::int FROM issue child WHERE child.workspace_id = i.workspace_id AND child.parent_issue_id = i.id
        AND (child.status = 'done' OR EXISTS (SELECT 1 FROM issue_status st WHERE st.workspace_id = child.workspace_id AND st.key = child.status AND st.category = 'done'))) AS children_done
FROM issue i
LEFT JOIN project p ON p.id = i.project_id AND p.workspace_id = i.workspace_id
LEFT JOIN issue parent ON parent.id = i.parent_issue_id AND parent.workspace_id = i.workspace_id
WHERE i.workspace_id = $1 AND i.id = $2;

-- name: ListCompletionSummaryReviewRecords :many
SELECT e.kind, e.source, e.reference, e.version, e.issue_revision AS evidence_revision,
       r.version AS review_version, r.issue_revision AS review_revision, r.conclusion, r.reason, r.created_at
FROM issue_review_decision r
JOIN issue_evidence e ON e.id = r.evidence_id AND e.workspace_id = r.workspace_id AND e.issue_id = r.issue_id
WHERE r.workspace_id = $1 AND r.issue_id = $2
ORDER BY r.created_at DESC, r.id DESC LIMIT 20;

-- name: ListCompletionSummaryPullRequests :many
SELECT pr.pr_number, pr.state, pr.html_url, pr.head_sha, pr.base_ref, pr.merged_at,
       pr.snapshot_fetched_at AS recorded_at, 'github'::text AS provider
FROM issue_pull_request link
JOIN github_pull_request pr ON pr.id = link.pull_request_id
WHERE pr.workspace_id = $1 AND link.issue_id = $2
UNION ALL
SELECT pr.pr_number, pr.state, pr.html_url, pr.head_sha, NULL::text AS base_ref, pr.merged_at,
       pr.updated_at AS recorded_at, pr.provider
FROM issue_vcs_pull_request link
JOIN vcs_pull_request pr ON pr.id = link.pull_request_id
WHERE pr.workspace_id = $1 AND link.issue_id = $2
ORDER BY recorded_at DESC LIMIT 20;

-- name: UpdateCompletionSummaryContent :exec
UPDATE completion_summary_delivery SET title = $2, rendered_markdown = $3
WHERE id = $1 AND status = 'sending';

-- name: CleanupCompletionSummaryOrphans :exec
WITH settings AS (
    DELETE FROM agent_completion_summary s WHERE NOT EXISTS (SELECT 1 FROM agent a WHERE a.id = s.agent_id AND a.workspace_id = s.workspace_id) OR NOT EXISTS (SELECT 1 FROM channel_installation i WHERE i.id = s.installation_id AND i.workspace_id = s.workspace_id AND i.agent_id = s.agent_id)
)
DELETE FROM completion_summary_delivery d WHERE NOT EXISTS (SELECT 1 FROM issue i WHERE i.id = d.issue_id AND i.workspace_id = d.workspace_id) OR NOT EXISTS (SELECT 1 FROM agent a WHERE a.id = d.agent_id AND a.workspace_id = d.workspace_id) OR NOT EXISTS (SELECT 1 FROM workspace w WHERE w.id = d.workspace_id);
