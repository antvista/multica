ALTER TABLE skill ADD COLUMN IF NOT EXISTS versioning_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE skill ADD COLUMN IF NOT EXISTS published_version_id UUID;
ALTER TABLE agent_skill ADD COLUMN IF NOT EXISTS pinned_version_id UUID;
CREATE TABLE IF NOT EXISTS skill_version (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 workspace_id UUID NOT NULL,
 skill_id UUID NOT NULL,
 version INTEGER NOT NULL CHECK (version > 0),
 request_id UUID NOT NULL,
 expected_updated_at TIMESTAMPTZ NOT NULL,
 snapshot JSONB NOT NULL,
 content_hash VARCHAR(80) NOT NULL,
 published_by UUID NOT NULL,
 published_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS task_skill_selection (
 task_id UUID PRIMARY KEY,
 workspace_id UUID NOT NULL,
 bundles JSONB NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS task_skill_preparation (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 task_id UUID NOT NULL,
 workspace_id UUID NOT NULL,
 attempt INTEGER NOT NULL,
 dispatched_at TIMESTAMPTZ NOT NULL,
 prepared_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 bundles JSONB NOT NULL
);
