CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS agent_completion_summary_binding_key ON agent_completion_summary (workspace_id, agent_id, installation_id);
