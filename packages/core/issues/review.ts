import { queryOptions, mutationOptions, useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { api, ApiError } from "../api";
import { inboxKeys } from "../inbox/queries";
import { githubKeys } from "../github/queries";
import type { CreateIssueEvidenceRequest, CreateIssueReviewDecisionRequest } from "../types/issue-review";
import { issueKeys } from "./queries";

export const issueReviewKeys = {
  all: (wsId: string, issueId: string) => [...issueKeys.all(wsId), "review", issueId] as const,
  evidence: (wsId: string, issueId: string) => [...issueReviewKeys.all(wsId, issueId), "evidence"] as const,
  decisions: (wsId: string, issueId: string) => [...issueReviewKeys.all(wsId, issueId), "decisions"] as const,
};

export function issueEvidenceOptions(wsId: string, issueId: string) {
  return queryOptions({
    queryKey: issueReviewKeys.evidence(wsId, issueId),
    queryFn: ({ signal }) => api.listIssueEvidence(wsId, issueId, signal),
    enabled: Boolean(wsId && issueId),
    staleTime: 0,
  });
}

export function issueReviewDecisionsOptions(wsId: string, issueId: string) {
  return queryOptions({
    queryKey: issueReviewKeys.decisions(wsId, issueId),
    queryFn: ({ signal }) => api.listIssueReviewDecisions(wsId, issueId, signal),
    enabled: Boolean(wsId && issueId),
    staleTime: 0,
  });
}

async function refreshIssueReview(qc: QueryClient, wsId: string, issueId: string) {
  await Promise.all([
    qc.invalidateQueries({ queryKey: issueReviewKeys.all(wsId, issueId) }),
    qc.invalidateQueries({ queryKey: issueKeys.detail(wsId, issueId) }),
    qc.invalidateQueries({ queryKey: githubKeys.pullRequests(issueId) }),
  ]);
}

export function createIssueEvidenceOptions(qc: QueryClient, wsId: string, issueId: string) {
  return mutationOptions({
    mutationFn: (input: CreateIssueEvidenceRequest) => api.createIssueEvidence(wsId, issueId, input),
    retry: false,
    onSuccess: () => refreshIssueReview(qc, wsId, issueId),
    onError: (error: Error) => error instanceof ApiError && error.status === 409 ? refreshIssueReview(qc, wsId, issueId) : undefined,
  });
}

export function createIssueReviewDecisionOptions(qc: QueryClient, wsId: string, issueId: string) {
  return mutationOptions({
    mutationFn: (input: CreateIssueReviewDecisionRequest) => api.createIssueReviewDecision(wsId, issueId, input),
    retry: false,
    onSuccess: async () => {
      await Promise.all([
        refreshIssueReview(qc, wsId, issueId),
        qc.invalidateQueries({ queryKey: inboxKeys.all(wsId) }),
        qc.invalidateQueries({ queryKey: inboxKeys.unreadSummary() }),
      ]);
    },
    onError: (error: Error) => error instanceof ApiError && error.status === 409 ? refreshIssueReview(qc, wsId, issueId) : undefined,
  });
}

export function useCreateIssueEvidence(wsId: string, issueId: string) {
  return useMutation(createIssueEvidenceOptions(useQueryClient(), wsId, issueId));
}

export function useCreateIssueReviewDecision(wsId: string, issueId: string) {
  return useMutation(createIssueReviewDecisionOptions(useQueryClient(), wsId, issueId));
}
