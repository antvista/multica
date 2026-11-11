CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_issue_review_decision_workspace_issue_created
    ON issue_review_decision (workspace_id, issue_id, created_at DESC, id DESC);
