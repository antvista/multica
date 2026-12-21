-- name: LockAgentSkillsForSelection :many
SELECT s.* FROM skill s JOIN agent_skill ask ON ask.skill_id=s.id
WHERE ask.agent_id=$1 AND ask.enabled=TRUE ORDER BY s.id FOR SHARE OF s, ask;

-- name: LockSkillForVersion :one
SELECT * FROM skill WHERE id = $1 AND workspace_id = $2 FOR UPDATE;

-- name: ListSkillVersions :many
SELECT id, workspace_id, skill_id, version, request_id, expected_updated_at, snapshot, content_hash, published_by, published_at FROM skill_version
WHERE skill_id=$1 AND workspace_id=$2 ORDER BY version DESC;

-- name: GetSkillVersion :one
SELECT id, workspace_id, skill_id, version, request_id, expected_updated_at, snapshot, content_hash, published_by, published_at FROM skill_version
WHERE id=$1 AND skill_id=$2 AND workspace_id=$3;

-- name: GetSkillVersionByRequest :one
SELECT id, workspace_id, skill_id, version, request_id, expected_updated_at, snapshot, content_hash, published_by, published_at FROM skill_version
WHERE skill_id=$1 AND request_id=$2 AND workspace_id=$3;

-- name: CreateSkillVersion :one
INSERT INTO skill_version(workspace_id,skill_id,version,request_id,expected_updated_at,snapshot,content_hash,published_by)
VALUES ($1,$2,(SELECT COALESCE(MAX(version),0)+1 FROM skill_version WHERE skill_id=$2),$3,$4,$5,$6,$7)
RETURNING id, workspace_id, skill_id, version, request_id, expected_updated_at, snapshot, content_hash, published_by, published_at;

-- name: SetPublishedSkillVersion :execrows
UPDATE skill SET published_version_id=$3, versioning_enabled=TRUE
WHERE id=$1 AND workspace_id=$2;

-- name: SetAgentSkillVersion :execrows
UPDATE agent_skill SET pinned_version_id=sqlc.narg('version_id')
WHERE agent_id=$1 AND skill_id=$2;

-- name: RemoveAgentSkillsExcept :exec
DELETE FROM agent_skill WHERE agent_id=$1 AND NOT (skill_id=ANY(sqlc.arg('skill_ids')::uuid[]));

-- name: ListAgentSkillVersionSelections :many
SELECT s.id, COALESCE(ask.pinned_version_id,s.published_version_id)::uuid AS version_id, sv.version, sv.snapshot
FROM skill s JOIN agent_skill ask ON ask.skill_id=s.id
LEFT JOIN skill_version sv ON sv.id=COALESCE(ask.pinned_version_id,s.published_version_id) AND sv.skill_id=s.id AND sv.workspace_id=s.workspace_id
WHERE ask.agent_id=$1 AND ask.enabled=TRUE AND s.versioning_enabled=TRUE;

-- name: GetTaskSkillSelection :one
SELECT task_id, workspace_id, bundles, created_at FROM task_skill_selection WHERE task_id=$1;

-- name: CreateTaskSkillSelection :exec
INSERT INTO task_skill_selection(task_id,workspace_id,bundles) VALUES($1,$2,$3) ON CONFLICT(task_id) DO NOTHING;

-- name: LockTaskForSkillSelection :one
SELECT * FROM agent_task_queue WHERE id=$1 FOR UPDATE;

-- name: GetTaskSkillPreparation :one
SELECT id,task_id,workspace_id,attempt,dispatched_at,prepared_at,bundles FROM task_skill_preparation WHERE task_id=$1 AND attempt=$2 AND dispatched_at=$3;

-- name: ListTaskSkillPreparations :many
SELECT id,task_id,workspace_id,attempt,dispatched_at,prepared_at,bundles FROM task_skill_preparation WHERE task_id=$1 ORDER BY prepared_at DESC;

-- name: CreateTaskSkillPreparation :exec
INSERT INTO task_skill_preparation(task_id,workspace_id,attempt,dispatched_at,bundles) VALUES($1,$2,$3,$4,$5);

-- name: DeleteSkillVersions :exec
DELETE FROM skill_version WHERE skill_id=$1 AND workspace_id=$2;

-- name: DeleteWorkspaceSkillVersions :exec
DELETE FROM skill_version WHERE workspace_id=$1;

-- name: DeleteWorkspaceTaskSkillSelections :exec
DELETE FROM task_skill_selection WHERE workspace_id=$1;

-- name: DeleteWorkspaceTaskSkillPreparations :exec
DELETE FROM task_skill_preparation WHERE workspace_id=$1;

-- name: DeleteTaskSkillSelections :exec
DELETE FROM task_skill_selection WHERE task_id=ANY(sqlc.arg('task_ids')::uuid[]);

-- name: DeleteTaskSkillPreparations :exec
DELETE FROM task_skill_preparation WHERE task_id=ANY(sqlc.arg('task_ids')::uuid[]);
