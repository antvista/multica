-- name: WorkflowGraphStorageExists :one
SELECT to_regclass('issue_workflow_graph') IS NOT NULL AND to_regclass('issue_workflow_graph_run') IS NOT NULL AS available;

-- name: LockWorkflowGraphMember :one
SELECT * FROM member WHERE user_id=$1 AND workspace_id=$2 FOR SHARE;

-- name: GetWorkflowGraph :one
SELECT * FROM issue_workflow_graph WHERE workspace_id=$1 AND workflow_id=$2;

-- name: SaveWorkflowGraph :one
INSERT INTO issue_workflow_graph (workspace_id,workflow_id,definition)
VALUES (sqlc.arg('workspace_id')::uuid,sqlc.arg('workflow_id')::uuid,sqlc.arg('definition')::jsonb)
ON CONFLICT (workflow_id) DO UPDATE SET definition=EXCLUDED.definition,version=issue_workflow_graph.version+1,updated_at=now()
WHERE issue_workflow_graph.workspace_id=EXCLUDED.workspace_id AND issue_workflow_graph.version=sqlc.arg('expected_version')::bigint
RETURNING *;

-- name: GetWorkflowGraphRun :one
SELECT * FROM issue_workflow_graph_run WHERE workspace_id=$1 AND issue_id=$2 AND id=$3;

-- name: GetWorkflowGraphRunByRequest :one
SELECT * FROM issue_workflow_graph_run WHERE workspace_id=$1 AND issue_id=$2 AND client_request_id=$3;

-- name: ListWorkflowGraphRuns :many
SELECT * FROM issue_workflow_graph_run WHERE workspace_id=$1 AND issue_id=$2 ORDER BY (state->>'status' IN ('active','blocked')) DESC,created_at DESC,id DESC LIMIT 20;

-- name: GetActiveWorkflowGraphRun :one
SELECT * FROM issue_workflow_graph_run WHERE workspace_id=$1 AND issue_id=$2 AND state->>'status' IN ('active','blocked') LIMIT 1;

-- name: LockWorkflowGraphRun :one
SELECT * FROM issue_workflow_graph_run WHERE workspace_id=$1 AND issue_id=$2 AND id=$3 FOR UPDATE;

-- name: CreateWorkflowGraphRun :one
INSERT INTO issue_workflow_graph_run (id,workspace_id,issue_id,workflow_id,graph_version,owner_id,client_request_id,state)
VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb) RETURNING *;

-- name: UpdateWorkflowGraphRun :one
UPDATE issue_workflow_graph_run SET state=$4::jsonb,requests=$5::jsonb,revision=revision+1,updated_at=now()
WHERE workspace_id=$1 AND issue_id=$2 AND id=$3 RETURNING *;

-- name: DeleteWorkflowGraph :exec
DELETE FROM issue_workflow_graph WHERE workspace_id=$1 AND workflow_id=$2;

-- name: DeleteWorkflowGraphRunsForIssue :exec
DELETE FROM issue_workflow_graph_run WHERE workspace_id=$1 AND issue_id=$2;

-- name: DeleteWorkflowGraphsForWorkspace :exec
DELETE FROM issue_workflow_graph WHERE workspace_id=$1;

-- name: DeleteWorkflowGraphRunsForWorkspace :exec
DELETE FROM issue_workflow_graph_run WHERE workspace_id=$1;
