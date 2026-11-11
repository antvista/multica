CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS issue_review_decision_evidence_uidx
    ON issue_review_decision (workspace_id, evidence_id);
