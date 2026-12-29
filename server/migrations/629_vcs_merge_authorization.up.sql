CREATE TABLE IF NOT EXISTS vcs_merge_authorization (
    workspace_id uuid NOT NULL,
    issue_id uuid NOT NULL,
    pull_request_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    head_sha text NOT NULL,
    target_branch text NOT NULL,
    authorized_by_id uuid NOT NULL,
    squash boolean NOT NULL DEFAULT false,
    remove_source_branch boolean NOT NULL DEFAULT false,
    expires_at timestamptz NOT NULL,
    consumed_at timestamptz
);
