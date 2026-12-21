-- Receipts deliberately outlive individual squads and agents: a missing result
-- is a tombstone (404), never permission to recreate a committed batch.
CREATE TABLE squad_construction_receipt (
    workspace_id UUID NOT NULL,
    actor_id UUID NOT NULL,
    client_request_id TEXT NOT NULL,
    payload_digest TEXT NOT NULL,
    scope_kind TEXT NOT NULL,
    scope_id UUID NOT NULL,
    squad_id UUID NOT NULL,
    agent_ids UUID[] NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
