CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS squad_construction_receipt_key ON squad_construction_receipt (workspace_id, actor_id, client_request_id);
