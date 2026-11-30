CREATE TABLE IF NOT EXISTS issue_workflow_graph (
    workflow_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
    definition jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS issue_workflow_graph_run (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    issue_id uuid NOT NULL,
    workflow_id uuid NOT NULL,
    graph_version bigint NOT NULL,
    owner_id uuid NOT NULL,
    client_request_id uuid NOT NULL,
    revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
    state jsonb NOT NULL,
    requests jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
