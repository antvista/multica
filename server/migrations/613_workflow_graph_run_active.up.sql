CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS issue_workflow_graph_run_active_uidx ON issue_workflow_graph_run (workspace_id, issue_id) WHERE state->>'status' IN ('active', 'blocked');
