CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS task_skill_preparation_claim_idx ON task_skill_preparation (task_id, attempt, dispatched_at);
