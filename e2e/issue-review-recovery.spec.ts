import { test as base, expect, type Page } from "@playwright/test";
import { TestApiClient } from "./fixtures";

declare global {
  interface Window {
    reviewRecoveryProbe: {
      documentId: string;
      blocked: boolean;
      sockets: WebSocket[];
      authenticated: number;
      closed: number;
    };
  }
}

const test = base.extend<{ review: { api: TestApiClient; issueId: string; workspaceId: string } }>({
  review: async ({ page }, use) => {
    const api = new TestApiClient();
    const run = crypto.randomUUID();
    const slug = `e2e-review-${run}`;
    let userId: string | undefined;
    let workspaceId: string | undefined;
    try {
      const auth = await api.loginNewReviewAccount(`e2e-review-${run}@multica.ai`, "Recovery Review User");
      userId = auth.user.id;
      expect(await api.getWorkspaces()).toEqual([]);
      const workspace = await api.createReviewWorkspace("Isolated Review Recovery", slug);
      workspaceId = workspace.id;
      expect(workspace.slug).toBe(slug);
      await api.markUserOnboarded();
      const issue = await api.createIssue("Isolated review recovery acceptance");
      await page.addInitScript((token) => {
        localStorage.setItem("multica_token", token!);
        localStorage.setItem("multica:chat:isOpen", "false");
        const NativeWebSocket = window.WebSocket;
        const probe = { documentId: crypto.randomUUID(), blocked: false, sockets: [] as WebSocket[], authenticated: 0, closed: 0 };
        window.reviewRecoveryProbe = probe;
        window.WebSocket = class extends NativeWebSocket {
          constructor(url: string | URL, protocols?: string | string[]) {
            super(url, protocols);
            if (new URL(url).pathname !== "/ws") return;
            probe.sockets.push(this);
            this.addEventListener("close", () => { probe.closed++; });
            this.addEventListener("message", (event) => {
              try {
                if (!probe.blocked && JSON.parse(String(event.data)).type === "auth_ack") probe.authenticated++;
              } catch { /* Ignore non-JSON application messages in the test probe. */ }
            });
            if (probe.blocked) this.close();
          }
        };
      }, api.getToken());
      await page.goto(`/${slug}/issues/${issue.id}`);
      await page.getByText("Evidence and review", { exact: true }).click();
      await expect(page.getByText("No evidence submitted yet.", { exact: true })).toBeVisible();
      await expect.poll(() => page.evaluate(() => window.reviewRecoveryProbe.authenticated)).toBeGreaterThan(0);
      await use({ api, issueId: issue.id, workspaceId });
    } finally {
      await page.close();
      if (workspaceId) {
        await api.cleanupReviewWorkspace();
        expect((await api.getWorkspaces()).some((w) => w.id === workspaceId)).toBeFalsy();
      }
      if (userId) await api.deleteIsolatedReviewAccount(userId);
    }
  },
});

test.beforeEach(() => {
  test.skip(process.env.MULTICA_RUN_REVIEW_ACCEPTANCE !== "1", "Requires explicit isolated deployed-data authorization");
});

async function submitEvidence(page: Page, issueId: string) {
  await page.getByLabel("Evidence reference", { exact: true }).fill(`https://example.test/recovery/${issueId}`);
  await page.getByLabel("Version", { exact: true }).fill("recovery-v1");
  await page.getByLabel("Source", { exact: true }).fill("manual-acceptance");
  const saved = page.waitForResponse((r) => r.url().endsWith(`/issues/${issueId}/evidence`) && r.request().method() === "POST");
  await page.getByRole("button", { name: "Submit evidence", exact: true }).click();
  const response = await saved;
  expect(response.ok()).toBeTruthy();
  const evidence = await response.json() as { id: string; version: string; issue_revision: number };
  expect(evidence.id).toEqual(expect.any(String));
  await expect(page.locator(`#evidence-${evidence.id}`).getByRole("button", { name: "Submit decision", exact: true })).toBeVisible();
  return evidence;
}

async function holdRealtime(page: Page) {
  const before = await page.evaluate(() => {
    const probe = window.reviewRecoveryProbe;
    const snapshot = { documentId: probe.documentId, authenticated: probe.authenticated, closed: probe.closed };
    probe.blocked = true;
    for (const socket of probe.sockets) {
      if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) socket.close();
    }
    return snapshot;
  });
  await expect.poll(() => page.evaluate(() => window.reviewRecoveryProbe.closed)).toBeGreaterThan(before.closed);
  return before;
}

test("real WebSocket reauthentication rereads review state without reloading", async ({ page, review }) => {
  const evidence = await submitEvidence(page, review.issueId);
  const snapshot = await holdRealtime(page);
  const baseURL = process.env.NEXT_PUBLIC_API_URL!;
  const headers = { Authorization: `Bearer ${review.api.getToken()}`, "X-Workspace-ID": review.workspaceId };
  const reason = "Reviewed during a real WebSocket interruption";
  const decision = await page.request.post(`${baseURL}/api/issues/${review.issueId}/review-decisions`, {
    headers,
    data: { evidence_id: evidence.id, issue_revision: evidence.issue_revision, version: evidence.version, conclusion: "confirmed", reason, client_request_id: crypto.randomUUID() },
  });
  expect(decision.status()).toBe(201);
  const card = page.locator(`#evidence-${evidence.id}`);
  await expect(card.getByText(reason, { exact: true })).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Submit decision", exact: true })).toBeVisible();
  const rereadEvidence = page.waitForResponse((r) => r.request().method() === "GET" && r.url().endsWith(`/issues/${review.issueId}/evidence`) && r.ok());
  const rereadDecisions = page.waitForResponse((r) => r.request().method() === "GET" && r.url().endsWith(`/issues/${review.issueId}/review-decisions`) && r.ok());
  const rereadInbox = page.waitForResponse((r) => r.request().method() === "GET" && new URL(r.url()).pathname === "/api/inbox/unread-summary" && r.ok(), { timeout: 15000 });
  await page.evaluate(() => { window.reviewRecoveryProbe.blocked = false; });
  await expect.poll(() => page.evaluate(() => window.reviewRecoveryProbe.authenticated), { timeout: 15000 }).toBeGreaterThan(snapshot.authenticated);
  await Promise.all([rereadEvidence, rereadDecisions, rereadInbox]);
  await expect(card.getByText(reason, { exact: true })).toBeVisible();
  await expect(card.getByRole("button", { name: "Submit decision", exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => window.reviewRecoveryProbe.documentId)).toBe(snapshot.documentId);
  const active = await page.request.get(`${baseURL}/api/inbox`, { headers });
  expect(active.ok()).toBeTruthy();
  expect((await active.json()).filter((item: { issue_id: string; type: string }) => item.issue_id === review.issueId && item.type === "review_requested")).toHaveLength(0);
});

test("lost committed decision response can be retried with the same payload and request ID", async ({ page, review }) => {
  const evidence = await submitEvidence(page, review.issueId);
  const snapshot = await holdRealtime(page);
  const card = page.locator(`#evidence-${evidence.id}`);
  const reason = "Report checked before the response was lost";
  await card.getByRole("combobox", { name: "Conclusion", exact: true }).selectOption("confirmed");
  await card.getByRole("textbox", { name: "Reason", exact: true }).fill(reason);
  const payloads: unknown[] = [];
  const committed: { id: string; status: number }[] = [];
  await page.route(`**/api/issues/${review.issueId}/review-decisions`, async (route) => {
    if (route.request().method() !== "POST") { await route.continue(); return; }
    payloads.push(route.request().postDataJSON());
    const response = await route.fetch({ maxRetries: 0 });
    const body = await response.json();
    committed.push({ id: body.id, status: response.status() });
    if (payloads.length === 1) await route.abort("failed");
    else await route.fulfill({ response });
  });
  await card.getByRole("button", { name: "Submit decision", exact: true }).click();
  await expect(card.getByRole("alert")).toBeVisible();
  expect(committed[0].status).toBe(201);
  await expect(card.getByRole("textbox", { name: "Reason", exact: true })).toHaveValue(reason);
  const replayed = page.waitForResponse((r) => r.url().endsWith(`/issues/${review.issueId}/review-decisions`) && r.request().method() === "POST");
  await card.getByRole("button", { name: "Submit decision", exact: true }).click();
  expect((await replayed).status()).toBe(200);
  await expect(card.getByRole("button", { name: "Submit decision", exact: true })).toHaveCount(0);
  await expect(card.getByText(reason, { exact: true })).toBeVisible();
  expect(payloads).toHaveLength(2);
  expect(payloads[1]).toEqual(payloads[0]);
  expect(committed[1]).toEqual({ id: committed[0].id, status: 200 });
  const baseURL = process.env.NEXT_PUBLIC_API_URL!;
  const headers = { Authorization: `Bearer ${review.api.getToken()}`, "X-Workspace-ID": review.workspaceId };
  const saved = await page.request.get(`${baseURL}/api/issues/${review.issueId}/review-decisions`, { headers });
  expect(saved.ok()).toBeTruthy();
  expect((await saved.json()).decisions).toEqual([expect.objectContaining({ id: committed[0].id, reason })]);
  await expect(card.getByRole("button", { name: "Submit decision", exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => window.reviewRecoveryProbe.documentId)).toBe(snapshot.documentId);
});

test("reconnection supersedes the first in-flight review read captured before a decision", async ({ page, review }) => {
  const evidence = await submitEvidence(page, review.issueId);
  let releaseOldRead!: () => void;
  const oldReadGate = new Promise<void>((resolve) => { releaseOldRead = resolve; });
  let capturedOldRead = false;
  let oldReadFinished = false;
  let freshReadFinished = false;
  let readCount = 0;
  const readURL = `**/api/issues/${review.issueId}/review-decisions`;
  await page.route(readURL, async (route) => {
    if (route.request().method() !== "GET") { await route.continue(); return; }
    const firstRead = ++readCount === 1;
    const response = await route.fetch({ maxRetries: 0 });
    const body = await response.json() as { decisions: { evidence_id: string; reason: string }[] };
    if (firstRead) {
      expect(body.decisions).toHaveLength(0);
      capturedOldRead = true;
      await oldReadGate;
      await route.fulfill({ response });
      oldReadFinished = true;
    } else {
      await route.fulfill({ response });
      if (body.decisions.some((row) => row.evidence_id === evidence.id)) freshReadFinished = true;
    }
  });
  try {
    await page.reload();
    await page.getByText("Evidence and review", { exact: true }).click();
    await expect.poll(() => capturedOldRead).toBeTruthy();
    await expect.poll(() => page.evaluate(() => window.reviewRecoveryProbe.authenticated)).toBeGreaterThan(0);
    const snapshot = await holdRealtime(page);
    const reason = "New decision must replace the delayed initial read";
    const headers = { Authorization: `Bearer ${review.api.getToken()}`, "X-Workspace-ID": review.workspaceId };
    const decision = await page.request.post(`${process.env.NEXT_PUBLIC_API_URL}/api/issues/${review.issueId}/review-decisions`, {
      headers,
      data: { evidence_id: evidence.id, issue_revision: evidence.issue_revision, version: evidence.version, conclusion: "confirmed", reason, client_request_id: crypto.randomUUID() },
    });
    expect(decision.status()).toBe(201);
    await page.evaluate(() => { window.reviewRecoveryProbe.blocked = false; });
    await expect.poll(() => page.evaluate(() => window.reviewRecoveryProbe.authenticated), { timeout: 15000 }).toBeGreaterThan(snapshot.authenticated);
    await expect.poll(() => freshReadFinished, { timeout: 8000 }).toBeTruthy();
    const card = page.locator(`#evidence-${evidence.id}`);
    await expect(card.getByText(reason, { exact: true })).toBeVisible();
    await expect(card.getByRole("button", { name: "Submit decision", exact: true })).toHaveCount(0);
    releaseOldRead();
    await expect.poll(() => oldReadFinished).toBeTruthy();
    await expect(card.getByText(reason, { exact: true })).toBeVisible();
    await expect(card.getByRole("button", { name: "Submit decision", exact: true })).toHaveCount(0);
    expect(await page.evaluate(() => window.reviewRecoveryProbe.documentId)).toBe(snapshot.documentId);
  } finally {
    releaseOldRead();
  }
});
