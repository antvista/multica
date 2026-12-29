-- name: ListAgentGitLabMergePermissions :many
SELECT p.* FROM agent_gitlab_merge_permission p
JOIN vcs_connection c ON c.id = p.connection_id AND c.workspace_id = p.workspace_id AND c.provider = 'gitlab'
WHERE p.workspace_id = $1 AND p.agent_id = $2
ORDER BY p.connection_id, p.project_path;

-- name: DeleteAgentGitLabMergePermissions :exec
DELETE FROM agent_gitlab_merge_permission WHERE workspace_id = $1 AND agent_id = $2;

-- name: DeleteConnectionAgentGitLabMergePermissions :exec
DELETE FROM agent_gitlab_merge_permission WHERE workspace_id = $1 AND connection_id = $2;

-- name: InsertAgentGitLabMergePermission :exec
INSERT INTO agent_gitlab_merge_permission (workspace_id, agent_id, connection_id, project_path, target_branches, allow_squash, allow_remove_source_branch, authorized_by_id)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8);

-- name: LockGitLabPermissionConnection :one
SELECT * FROM vcs_connection WHERE id = $1 AND workspace_id = $2 AND provider = 'gitlab' FOR SHARE;
