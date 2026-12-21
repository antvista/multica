CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS issue_workflow_graph_run_request_uidx ON issue_workflow_graph_run (workspace_id, issue_id, client_request_id);
