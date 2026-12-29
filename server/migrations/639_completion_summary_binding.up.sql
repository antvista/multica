ALTER TABLE agent_completion_summary ADD COLUMN IF NOT EXISTS installation_id UUID;

WITH matches AS (
    SELECT s.workspace_id, s.agent_id, s.target_id,
           min(i.id::text)::uuid AS installation_id
    FROM agent_completion_summary s
    JOIN channel_chat_session_binding b ON b.chat_session_id = s.target_id
    JOIN channel_installation i ON i.id = b.installation_id AND i.channel_type = b.channel_type
    JOIN chat_session c ON c.id = b.chat_session_id
    WHERE s.installation_id IS NULL
      AND i.workspace_id = s.workspace_id AND i.agent_id = s.agent_id
      AND c.workspace_id = s.workspace_id AND c.agent_id = s.agent_id
    GROUP BY s.workspace_id, s.agent_id, s.target_id
    HAVING count(DISTINCT i.id) = 1
)
UPDATE agent_completion_summary s
SET installation_id = m.installation_id
FROM matches m
WHERE s.workspace_id = m.workspace_id AND s.agent_id = m.agent_id
  AND s.target_id = m.target_id AND s.installation_id IS NULL;

-- Preserve unmappable settings, but never send through an unverified binding.
UPDATE agent_completion_summary
SET enabled = FALSE, enabled_at = NULL
WHERE installation_id IS NULL AND enabled;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'agent_completion_summary'::regclass
          AND conname = 'agent_completion_summary_enabled_binding'
    ) THEN
        ALTER TABLE agent_completion_summary
            ADD CONSTRAINT agent_completion_summary_enabled_binding
            CHECK (NOT enabled OR installation_id IS NOT NULL);
    END IF;
END
$$;
