// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { ApiClient } from "./client";

const evidence = {
  id: "e-1", sequence: 1, workspace_id: "ws-1", issue_id: "i-1", issue_revision: 3,
  kind: "test_report", source: "ci", reference: "https://example.test/report", version: "commit-a",
  collected_at: "2026-11-11T00:00:00Z", reviewer_id: "u-1", actor_id: "u-2",
  client_request_id: "req-1", created_at: "2026-11-11T00:00:00Z",
};
const decision = { ...evidence, evidence_id: "e-1", conclusion: "confirmed", reason: "Tests verified" };
const input = { issue_revision: 3, kind: "test_report", source: "ci", reference: evidence.reference, version: "commit-a", collected_at: evidence.collected_at, reviewer_id: "u-1", client_request_id: "req-1" };
function respond(body: unknown, status = 200) {
  const fetchMock = vi.fn().mockImplementation(async () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}
afterEach(() => vi.unstubAllGlobals());

it("loads evidence and isolates requests by workspace with encoded issue paths", async () => {
  const fetchMock = respond({ evidence: [evidence] });
  const rows = await new ApiClient("https://api.example.test").listIssueEvidence("ws-1", "ABC/1");
  expect(rows.evidence[0]).toEqual(evidence);
  expect(fetchMock.mock.calls[0]?.[0]).toBe("https://api.example.test/api/issues/ABC%2F1/evidence");
  expect(fetchMock.mock.calls[0]?.[1].headers["X-Workspace-ID"]).toBe("ws-1");
});

it("preserves unknown review conclusions without treating them as confirmed", async () => {
  respond({ decisions: [{ ...decision, conclusion: "future-result" }] });
  const rows = await new ApiClient("https://api.example.test").listIssueReviewDecisions("ws-1", "i-1");
  expect(rows.decisions[0]?.conclusion).toBe("unknown");
  expect(rows.decisions[0]?.id).toBe("e-1");
});

it.each([{}, { evidence: null }, { evidence: [null] }, { evidence: [{ ...evidence, issue_revision: -1 }] }])("safely parses malformed evidence lists: %j", async (body) => {
  respond(body);
  expect(await new ApiClient("https://api.example.test").listIssueEvidence("ws-1", "i-1")).toEqual({ evidence: [] });
});

it.each([{ decisions: "bad" }, { decisions: [{}] }])("safely parses malformed decision lists: %j", async (body) => {
  respond(body);
  expect(await new ApiClient("https://api.example.test").listIssueReviewDecisions("ws-1", "i-1")).toEqual({ decisions: [] });
});

it("sends evidence with the caller's stable request ID and rejects malformed write results", async () => {
  const fetchMock = respond(evidence, 201);
  const client = new ApiClient("https://api.example.test");
  expect(await client.createIssueEvidence("ws-1", "i-1", input)).toEqual(evidence);
  expect(JSON.parse(fetchMock.mock.calls[0]?.[1].body)).toEqual(input);
  expect(fetchMock.mock.calls[0]?.[1].method).toBe("POST");
  respond({});
  await expect(client.createIssueEvidence("ws-1", "i-1", input)).rejects.toThrow(/malformed/);
});

it("sends a version-bound human decision and rejects malformed responses", async () => {
  const request = { evidence_id: "e-1", issue_revision: 3, version: "commit-a", conclusion: "confirmed" as const, reason: "Verified", client_request_id: "decision-req" };
  const fetchMock = respond(decision, 201);
  const client = new ApiClient("https://api.example.test");
  expect((await client.createIssueReviewDecision("ws-1", "i-1", request)).conclusion).toBe("confirmed");
  expect(fetchMock.mock.calls[0]?.[0]).toBe("https://api.example.test/api/issues/i-1/review-decisions");
  expect(JSON.parse(fetchMock.mock.calls[0]?.[1].body)).toEqual(request);
  respond({});
  await expect(client.createIssueReviewDecision("ws-1", "i-1", request)).rejects.toThrow(/malformed/);
});

it.each([undefined, "", "   "])("rejects a decision write response with an incomplete reason: %j", async (reason) => {
  respond({ ...decision, reason }, 201);
  await expect(new ApiClient("https://api.example.test").createIssueReviewDecision("ws-1", "i-1", {
    evidence_id: "e-1", issue_revision: 3, version: "commit-a", conclusion: "confirmed", reason: "Verified", client_request_id: "req-1",
  })).rejects.toThrow(/malformed/);
});

it("does not convert server version conflicts into success", async () => {
  respond({ error: "issue revision has changed" }, 409);
  await expect(new ApiClient("https://api.example.test").createIssueEvidence("ws-1", "i-1", input)).rejects.toMatchObject({ status: 409 });
});
