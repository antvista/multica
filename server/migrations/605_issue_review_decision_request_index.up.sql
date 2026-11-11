CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS issue_review_decision_request_uidx
    ON issue_review_decision (workspace_id, issue_id, actor_id, client_request_id);
