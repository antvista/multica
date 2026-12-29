CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS vcs_merge_authorization_key ON vcs_merge_authorization (workspace_id, issue_id, pull_request_id);
