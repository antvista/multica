CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS agent_completion_summary_key ON agent_completion_summary (workspace_id, agent_id);
