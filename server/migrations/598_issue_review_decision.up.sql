-- One immutable human conclusion for submitted evidence. The application
-- verifies the evidence's workspace, issue, revision and version before write.
CREATE TABLE IF NOT EXISTS issue_review_decision (
    id UUID NOT NULL DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL,
    issue_id UUID NOT NULL,
    evidence_id UUID NOT NULL,
    issue_revision BIGINT NOT NULL CHECK (issue_revision >= 0),
    version TEXT NOT NULL CHECK (char_length(version) BETWEEN 1 AND 256),
    actor_id UUID NOT NULL,
    conclusion TEXT NOT NULL CHECK (conclusion IN ('confirmed', 'partially_confirmed', 'evidence_insufficient')),
    reason TEXT NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 4000),
    client_request_id UUID NOT NULL,
    request_payload JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
