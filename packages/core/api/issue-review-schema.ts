import { z } from "zod";

const id = z.string().min(1);
const revision = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const base = {
  id,
  workspace_id: id,
  issue_id: id,
  issue_revision: revision,
  version: z.string().min(1),
  actor_id: id,
  client_request_id: id,
  created_at: z.string().min(1),
};

export const IssueEvidenceSchema = z.object({
  ...base,
  sequence: revision,
  kind: z.string().min(1),
  source: z.string().min(1),
  reference: z.string().min(1),
  collected_at: z.string().min(1),
  reviewer_id: id,
  target_branch: z.string().nullable().optional(),
}).loose();

export const IssueReviewDecisionSchema = z.object({
  ...base,
  evidence_id: id,
  conclusion: z.string().transform((value) => {
    switch (value) {
      case "confirmed":
      case "partially_confirmed":
      case "evidence_insufficient":
        return value;
      default:
        return "unknown";
    }
  }),
  reason: z.string().default(""),
}).loose();

export const IssueReviewDecisionWriteSchema = IssueReviewDecisionSchema.extend({
  reason: z.string().refine((value) => value.trim().length > 0),
});

export const ListIssueEvidenceResponseSchema = z.object({ evidence: z.array(IssueEvidenceSchema).default([]) }).loose();
export const ListIssueReviewDecisionsResponseSchema = z.object({ decisions: z.array(IssueReviewDecisionSchema).default([]) }).loose();
