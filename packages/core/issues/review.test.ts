// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { setApiInstance } from "../api";
import { ApiClient, ApiError } from "../api/client";
import { issueKeys } from "./queries";
import { inboxKeys } from "../inbox/queries";
import { issueEvidenceOptions, issueReviewDecisionsOptions, createIssueEvidenceOptions, createIssueReviewDecisionOptions } from "./review";

const input = { issue_revision: 3, kind: "report", source: "ci", reference: "report", version: "a", collected_at: "2026-11-11T00:00:00Z", reviewer_id: "u-1", client_request_id: "stable-request" };
const decisionInput = { evidence_id: "e-1", issue_revision: 3, version: "a", conclusion: "confirmed" as const, reason: "Verified", client_request_id: "stable-decision-request" };
afterEach(() => vi.restoreAllMocks());

it("isolates evidence/decision keys by workspace and reuses the issue reconnect prefix", async () => {
  const client = new ApiClient("https://api.example.test");
  const listEvidence = vi.spyOn(client, "listIssueEvidence").mockResolvedValue({ evidence: [] });
  const listDecisions = vi.spyOn(client, "listIssueReviewDecisions").mockResolvedValue({ decisions: [] });
  setApiInstance(client);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const a = issueEvidenceOptions("ws-a", "i-1");
  const b = issueEvidenceOptions("ws-b", "i-1");
  expect(a.queryKey.slice(0, 2)).toEqual(issueKeys.all("ws-a"));
  expect(a.queryKey).not.toEqual(b.queryKey);
  expect(issueReviewDecisionsOptions("ws-a", "i-1").queryKey).not.toEqual(a.queryKey);
  await qc.fetchQuery(a);
  await qc.fetchQuery(issueReviewDecisionsOptions("ws-a", "i-1"));
  expect(listEvidence).toHaveBeenCalledWith("ws-a", "i-1", expect.any(AbortSignal));
  expect(listDecisions).toHaveBeenCalledWith("ws-a", "i-1", expect.any(AbortSignal));
  await qc.invalidateQueries({ queryKey: issueKeys.all("ws-a"), refetchType: "none" });
  expect(qc.getQueryState(a.queryKey)?.isInvalidated).toBe(true);
  qc.clear();
});

it("invalidates both review lists only after evidence is saved", async () => {
  const client = new ApiClient("https://api.example.test");
  const create = vi.spyOn(client, "createIssueEvidence").mockResolvedValue({ id: "e-1" } as Awaited<ReturnType<ApiClient["createIssueEvidence"]>>);
  setApiInstance(client);
  const qc = new QueryClient();
  const evidenceKey = issueEvidenceOptions("ws-1", "i-1").queryKey;
  const decisionKey = issueReviewDecisionsOptions("ws-1", "i-1").queryKey;
  qc.setQueryData(evidenceKey, { evidence: [] });
  qc.setQueryData(decisionKey, { decisions: [] });
  qc.setQueryData(issueEvidenceOptions("ws-2", "i-1").queryKey, { evidence: [] });
  await qc.getMutationCache().build(qc, createIssueEvidenceOptions(qc, "ws-1", "i-1")).execute(input);
  expect(create).toHaveBeenCalledWith("ws-1", "i-1", input);
  expect(qc.getQueryState(evidenceKey)?.isInvalidated).toBe(true);
  expect(qc.getQueryState(decisionKey)?.isInvalidated).toBe(true);
  expect(qc.getQueryState(issueEvidenceOptions("ws-2", "i-1").queryKey)?.isInvalidated).toBe(false);
  qc.clear();
});

it("refreshes inbox and decision projections after a confirmed server write", async () => {
  const client = new ApiClient("https://api.example.test");
  const create = vi.spyOn(client, "createIssueReviewDecision").mockResolvedValue({ id: "d-1" } as Awaited<ReturnType<ApiClient["createIssueReviewDecision"]>>);
  setApiInstance(client);
  const qc = new QueryClient();
  qc.setQueryData(inboxKeys.list("ws-1"), []);
  qc.setQueryData(inboxKeys.unreadSummary(), []);
  await qc.getMutationCache().build(qc, createIssueReviewDecisionOptions(qc, "ws-1", "i-1")).execute(decisionInput);
  expect(create).toHaveBeenCalledWith("ws-1", "i-1", decisionInput);
  expect(qc.getQueryState(inboxKeys.list("ws-1"))?.isInvalidated).toBe(true);
  expect(qc.getQueryState(inboxKeys.unreadSummary())?.isInvalidated).toBe(true);
  qc.clear();
});

it("refreshes a stale issue on version conflict without adding an optimistic decision", async () => {
  const client = new ApiClient("https://api.example.test");
  vi.spyOn(client, "createIssueReviewDecision").mockRejectedValue(new ApiError("version changed", 409, "Conflict"));
  setApiInstance(client);
  const qc = new QueryClient();
  const key = issueReviewDecisionsOptions("ws-1", "i-1").queryKey;
  const initial = { decisions: [] };
  qc.setQueryData(key, initial);
  qc.setQueryData(issueKeys.detail("ws-1", "i-1"), { id: "i-1", revision: 3 });
  qc.setQueryData(["github", "pull-requests", "i-1"], { pull_requests: [{ head_sha: "a" }] });
  await expect(qc.getMutationCache().build(qc, createIssueReviewDecisionOptions(qc, "ws-1", "i-1")).execute(decisionInput)).rejects.toMatchObject({ status: 409 });
  expect(qc.getQueryData(key)).toEqual(initial);
  expect(qc.getQueryState(issueKeys.detail("ws-1", "i-1"))?.isInvalidated).toBe(true);
  expect(qc.getQueryState(["github", "pull-requests", "i-1"])?.isInvalidated).toBe(true);
  qc.clear();
});
