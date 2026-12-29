CREATE TABLE agent_completion_summary (
    workspace_id UUID NOT NULL,
    agent_id UUID NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT FALSE,
    target_id UUID,
    enabled_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (NOT enabled OR (target_id IS NOT NULL AND enabled_at IS NOT NULL))
);
CREATE TABLE completion_summary_delivery (
    id UUID NOT NULL DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL,
    agent_id UUID NOT NULL,
    issue_id UUID NOT NULL,
    issue_revision BIGINT NOT NULL,
    issue_identifier TEXT NOT NULL,
    target_id UUID NOT NULL,
    installation_id UUID NOT NULL,
    title TEXT NOT NULL,
    rendered_markdown TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','sent','failed','cancelled')),
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    upstream_message_id TEXT,
    delivered_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
