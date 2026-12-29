CREATE TABLE agent_gitlab_merge_permission (
    workspace_id UUID NOT NULL,
    agent_id UUID NOT NULL,
    connection_id UUID NOT NULL,
    project_path TEXT NOT NULL,
    target_branches TEXT[] NOT NULL,
    allow_squash BOOLEAN NOT NULL DEFAULT FALSE,
    allow_remove_source_branch BOOLEAN NOT NULL DEFAULT FALSE,
    authorized_by_id UUID NOT NULL
);
