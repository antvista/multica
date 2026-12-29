CREATE INDEX CONCURRENTLY IF NOT EXISTS completion_summary_binding_latest ON completion_summary_delivery (workspace_id, agent_id, installation_id, created_at DESC, id DESC);
