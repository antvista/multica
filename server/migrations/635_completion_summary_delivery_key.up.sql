CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS completion_summary_delivery_key ON completion_summary_delivery (issue_id, issue_revision, agent_id, target_id, installation_id);
