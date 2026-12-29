CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS agent_gitlab_merge_permission_key ON agent_gitlab_merge_permission (workspace_id, agent_id, connection_id, project_path);
