DROP TABLE IF EXISTS task_skill_preparation;
DROP TABLE IF EXISTS task_skill_selection;
DROP TABLE IF EXISTS skill_version;
ALTER TABLE agent_skill DROP COLUMN IF EXISTS pinned_version_id;
ALTER TABLE skill DROP COLUMN IF EXISTS published_version_id;
ALTER TABLE skill DROP COLUMN IF EXISTS versioning_enabled;
