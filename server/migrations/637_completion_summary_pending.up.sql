CREATE INDEX CONCURRENTLY IF NOT EXISTS completion_summary_pending ON completion_summary_delivery (created_at) WHERE status IN ('pending','sending');
