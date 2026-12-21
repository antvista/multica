CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_issue_evidence_workspace_issue_sequence
    ON issue_evidence (workspace_id, issue_id, sequence DESC);
