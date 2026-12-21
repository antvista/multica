CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS issue_evidence_request_uidx
    ON issue_evidence (workspace_id, issue_id, actor_id, client_request_id);
