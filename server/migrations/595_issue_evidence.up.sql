-- Immutable evidence captured against one issue revision. Relationships are
-- validated by the application so issue/workspace teardown remains explicit.
CREATE TABLE IF NOT EXISTS issue_evidence (
    id UUID NOT NULL DEFAULT gen_random_uuid(),
    sequence BIGSERIAL NOT NULL,
    workspace_id UUID NOT NULL,
    issue_id UUID NOT NULL,
    issue_revision BIGINT NOT NULL CHECK (issue_revision >= 0),
    kind TEXT NOT NULL CHECK (char_length(kind) BETWEEN 1 AND 64),
    source TEXT NOT NULL CHECK (char_length(source) BETWEEN 1 AND 128),
    reference TEXT NOT NULL CHECK (char_length(reference) BETWEEN 1 AND 2048),
    version TEXT NOT NULL CHECK (char_length(version) BETWEEN 1 AND 256),
    collected_at TIMESTAMPTZ NOT NULL,
    reviewer_id UUID NOT NULL,
    actor_id UUID NOT NULL,
    client_request_id UUID NOT NULL,
    request_payload JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
