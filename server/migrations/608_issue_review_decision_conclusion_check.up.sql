-- Existing tables skipped by migration 598 may still enforce obsolete values.
-- Validate atomically; historical conclusions must not be silently reinterpreted.
ALTER TABLE issue_review_decision
    DROP CONSTRAINT IF EXISTS issue_review_decision_conclusion_check,
    ADD CONSTRAINT issue_review_decision_conclusion_check
        CHECK (conclusion IN ('confirmed', 'partially_confirmed', 'evidence_insufficient'));
