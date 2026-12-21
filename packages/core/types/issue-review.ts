export type IssueReviewConclusion = "confirmed" | "partially_confirmed" | "evidence_insufficient";

export interface IssueEvidence {
  id: string;
  sequence: number;
  workspace_id: string;
  issue_id: string;
  issue_revision: number;
  kind: string;
  source: string;
  reference: string;
  version: string;
  target_branch?: string | null;
  collected_at: string;
  reviewer_id: string;
  actor_id: string;
  client_request_id: string;
  created_at: string;
}

export interface IssueReviewDecision {
  id: string;
  workspace_id: string;
  issue_id: string;
  evidence_id: string;
  issue_revision: number;
  version: string;
  actor_id: string;
  conclusion: IssueReviewConclusion | "unknown";
  reason: string;
  client_request_id: string;
  created_at: string;
}

export interface CreateIssueEvidenceRequest {
  issue_revision: number;
  kind: string;
  source: string;
  reference: string;
  version: string;
  target_branch?: string | null;
  collected_at: string;
  reviewer_id: string;
  client_request_id: string;
}

export interface CreateIssueReviewDecisionRequest {
  evidence_id: string;
  issue_revision: number;
  version: string;
  conclusion: IssueReviewConclusion;
  reason: string;
  client_request_id: string;
}

export interface ListIssueEvidenceResponse { evidence: IssueEvidence[] }
export interface ListIssueReviewDecisionsResponse { decisions: IssueReviewDecision[] }
