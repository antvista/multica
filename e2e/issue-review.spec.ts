import { test, expect } from "@playwright/test";
import { TestApiClient } from "./fixtures";

test("isolated human evidence review persists and archives its inbox reminder", async ({ page }) => {
  test.skip(process.env.MULTICA_RUN_REVIEW_ACCEPTANCE !== "1", "Requires explicit isolated deployed-data authorization");
  const api = new TestApiClient();
  const run = crypto.randomUUID();
  const slug = `e2e-review-${run}`;
  let workspaceId: string | undefined;
  let userId: string | undefined;
  try {
    const auth = await api.loginNewReviewAccount(`e2e-review-${run}@multica.ai`, "Review Acceptance User");
    userId = auth.user.id;
    expect(await api.getWorkspaces()).toEqual([]);
    const workspace = await api.createReviewWorkspace("Isolated Review Acceptance", slug);
    expect(workspace.slug).toBe(slug);
    workspaceId = workspace.id;
    await api.markUserOnboarded();
    const issue = await api.createIssue("Isolated evidence acceptance");
    await page.addInitScript((token) => {
      localStorage.setItem("multica_token", token!);
      localStorage.setItem("multica:chat:isOpen", "false");
    }, api.getToken());
    await page.goto(`/${slug}/issues/${issue.id}`);
    await page.getByText("Evidence and review", { exact: true }).click();
    await expect(page.getByText("No evidence submitted yet.", { exact: true })).toBeVisible();
    const reference = `https://example.test/review/${run}`;
    await page.getByLabel("Evidence reference", { exact: true }).fill(reference);
    await page.getByLabel("Version", { exact: true }).fill("acceptance-v1");
    await page.getByLabel("Source", { exact: true }).fill("manual-acceptance");
    const saved = page.waitForResponse((r) => r.url().endsWith(`/issues/${issue.id}/evidence`) && r.request().method() === "POST");
    await page.getByRole("button", { name: "Submit evidence", exact: true }).click();
    const evidenceResponse = await saved;
    expect(evidenceResponse.ok()).toBeTruthy();
    const evidence = await evidenceResponse.json();
    expect(evidence.id).toEqual(expect.any(String));
    const base = process.env.NEXT_PUBLIC_API_URL!;
    const headers = { Authorization: `Bearer ${api.getToken()}`, "X-Workspace-ID": workspaceId };
    const inboxResponse = await page.request.get(`${base}/api/inbox`, { headers });
    expect(inboxResponse.ok()).toBeTruthy();
    const inbox = await inboxResponse.json();
    const reminder = inbox.find((item: { issue_id: string; type: string }) => item.issue_id === issue.id && item.type === "review_requested");
    expect(reminder).toBeDefined();
    await page.reload();
    await page.getByText("Evidence and review", { exact: true }).click();
    const card = page.locator(`#evidence-${evidence.id}`);
    await expect(card.getByRole("link", { name: reference })).toBeVisible();
    await card.getByRole("combobox", { name: "Conclusion", exact: true }).selectOption("confirmed");
    await card.getByRole("textbox", { name: "Reason", exact: true }).fill("Verified isolated report and captured version");
    const decided = page.waitForResponse((r) => r.url().endsWith(`/issues/${issue.id}/review-decisions`) && r.request().method() === "POST");
    await card.getByRole("button", { name: "Submit decision", exact: true }).click();
    const decisionResponse = await decided;
    expect(decisionResponse.ok(), `Decision status ${decisionResponse.status()}: ${await decisionResponse.text()}`).toBeTruthy();
    await page.reload();
    await page.getByText("Evidence and review", { exact: true }).click();
    await expect(card.getByText("Verified isolated report and captured version", { exact: true })).toBeVisible();
    await expect(card.getByRole("button", { name: "Submit decision", exact: true })).toHaveCount(0);
    const archived = await page.request.get(`${base}/api/inbox/archived`, { headers });
    expect(archived.ok()).toBeTruthy();
    expect((await archived.json()).some((item: { id: string }) => item.id === reminder.id)).toBeTruthy();
  } finally {
    if (workspaceId) {
      await api.cleanupReviewWorkspace();
      expect((await api.getWorkspaces()).some((w) => w.id === workspaceId)).toBeFalsy();
    }
    if (userId) await api.deleteIsolatedReviewAccount(userId);
  }
});

test("insufficient evidence can be resubmitted while superseded evidence cannot be approved", async ({ page }) => {
  test.skip(process.env.MULTICA_RUN_REVIEW_ACCEPTANCE !== "1", "Requires explicit isolated deployed-data authorization");
  const api = new TestApiClient();
  const run = crypto.randomUUID();
  const slug = `e2e-review-${run}`;
  let workspaceId: string | undefined;
  let userId: string | undefined;
  try {
    const auth = await api.loginNewReviewAccount(`e2e-review-${run}@multica.ai`, "Review Rework User");
    userId = auth.user.id;
    expect(await api.getWorkspaces()).toEqual([]);
    const workspace = await api.createReviewWorkspace("Isolated Review Rework", slug);
    workspaceId = workspace.id;
    expect(workspace.slug).toBe(slug);
    await api.markUserOnboarded();
    const issue = await api.createIssue("Isolated evidence rework acceptance");
    const base = process.env.NEXT_PUBLIC_API_URL!;
    const headers = { Authorization: `Bearer ${api.getToken()}`, "X-Workspace-ID": workspaceId };
    await page.addInitScript((token) => {
      localStorage.setItem("multica_token", token!);
      localStorage.setItem("multica:chat:isOpen", "false");
    }, api.getToken());
    await page.goto(`/${slug}/issues/${issue.id}`);
    await page.getByText("Evidence and review", { exact: true }).click();
    await expect(page.getByText("No evidence submitted yet.", { exact: true })).toBeVisible();
    const reference = `https://example.test/rework/${run}`;
    const submitEvidence = async (version: string) => {
      await page.getByLabel("Evidence reference", { exact: true }).fill(reference);
      await page.getByLabel("Version", { exact: true }).fill(version);
      await page.getByLabel("Source", { exact: true }).fill("manual-acceptance");
      const saved = page.waitForResponse((r) => r.url().endsWith(`/issues/${issue.id}/evidence`) && r.request().method() === "POST");
      await page.getByRole("button", { name: "Submit evidence", exact: true }).click();
      const response = await saved;
      expect(response.ok(), `Evidence status ${response.status()}`).toBeTruthy();
      const evidence = await response.json();
      expect(evidence.id).toEqual(expect.any(String));
      await expect(page.locator(`#evidence-${evidence.id}`)).toBeVisible();
      return evidence as { id: string; version: string; issue_revision: number; sequence: number };
    };
    const decide = async (id: string, conclusion: string, reason: string) => {
      const card = page.locator(`#evidence-${id}`);
      await card.getByRole("combobox", { name: "Conclusion", exact: true }).selectOption(conclusion);
      await card.getByRole("textbox", { name: "Reason", exact: true }).fill(reason);
      const saved = page.waitForResponse((r) => r.url().endsWith(`/issues/${issue.id}/review-decisions`) && r.request().method() === "POST");
      await card.getByRole("button", { name: "Submit decision", exact: true }).click();
      const response = await saved;
      expect(response.ok(), `Decision status ${response.status()}: ${await response.text()}`).toBeTruthy();
      await expect(card.getByText(reason, { exact: true })).toBeVisible();
    };
    const first = await submitEvidence("rework-v1");
    await decide(first.id, "evidence_insufficient", "Report lacks independent verification");
    const second = await submitEvidence("rework-v2");
    const reminders = await page.request.get(`${base}/api/inbox`, { headers });
    expect(reminders.ok()).toBeTruthy();
    const reminder = (await reminders.json()).find((item: { issue_id: string; type: string }) => item.issue_id === issue.id && item.type === "review_requested");
    expect(reminder).toBeDefined();
    const third = await submitEvidence("rework-v3");
    expect(third.sequence).toBeGreaterThan(second.sequence);
    expect(third.issue_revision).toBe(second.issue_revision);
    await page.reload();
    await page.getByText("Evidence and review", { exact: true }).click();
    const outdated = page.locator(`#evidence-${second.id}`);
    await expect(outdated.getByText("This evidence is outdated. Submit evidence for the current task version.", { exact: true })).toBeVisible();
    await expect(outdated.getByRole("button", { name: "Submit decision", exact: true })).toHaveCount(0);
    const rejected = await page.request.post(`${base}/api/issues/${issue.id}/review-decisions`, {
      headers,
      data: { evidence_id: second.id, issue_revision: second.issue_revision, version: second.version, conclusion: "confirmed", reason: "Attempt to approve superseded report", client_request_id: crypto.randomUUID() },
    });
    expect(rejected.status()).toBe(409);
    const currentReminders = await page.request.get(`${base}/api/inbox`, { headers });
    expect(currentReminders.ok()).toBeTruthy();
    const actionable = (await currentReminders.json()).filter((item: { issue_id: string; type: string }) => item.issue_id === issue.id && item.type === "review_requested");
    expect(actionable).toHaveLength(1);
    expect(actionable[0].id).not.toBe(reminder.id);
    expect(actionable[0].details.evidence_id).toBe(third.id);
    await decide(third.id, "confirmed", "Verified supplemented report");
    const archived = await page.request.get(`${base}/api/inbox/archived`, { headers });
    expect(archived.ok()).toBeTruthy();
    expect((await archived.json()).some((item: { id: string }) => item.id === actionable[0].id)).toBeTruthy();
    await page.reload();
    await page.getByText("Evidence and review", { exact: true }).click();
    await expect(page.locator(`#evidence-${first.id}`).getByText("Report lacks independent verification", { exact: true })).toBeVisible();
    await expect(page.locator(`#evidence-${third.id}`).getByText("Verified supplemented report", { exact: true })).toBeVisible();
    const decisions = await page.request.get(`${base}/api/issues/${issue.id}/review-decisions`, { headers });
    expect(decisions.ok()).toBeTruthy();
    const rows = (await decisions.json()).decisions as { evidence_id: string; conclusion: string }[];
    expect(rows).toHaveLength(2);
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ evidence_id: first.id, conclusion: "evidence_insufficient" }),
      expect.objectContaining({ evidence_id: third.id, conclusion: "confirmed" }),
    ]));
    expect(rows.some((row) => row.evidence_id === second.id)).toBeFalsy();
    const current = await page.request.get(`${base}/api/issues/${issue.id}`, { headers });
    expect(current.ok()).toBeTruthy();
    expect((await current.json()).status).toBe(issue.status);
  } finally {
    if (workspaceId) {
      await api.cleanupReviewWorkspace();
      expect((await api.getWorkspaces()).some((w) => w.id === workspaceId)).toBeFalsy();
    }
    if (userId) await api.deleteIsolatedReviewAccount(userId);
  }
});

test("independent reviewer clients save one concurrent decision and reread it after offline recovery", async ({ page, browser, baseURL }) => {
  test.skip(process.env.MULTICA_RUN_REVIEW_ACCEPTANCE !== "1", "Requires explicit isolated deployed-data authorization");
  const api = new TestApiClient();
  const run = crypto.randomUUID();
  const slug = `e2e-review-${run}`;
  const secondContext = await browser.newContext({ baseURL });
  let workspaceId: string | undefined;
  let userId: string | undefined;
  try {
    const auth = await api.loginNewReviewAccount(`e2e-review-${run}@multica.ai`, "Concurrent Review User");
    userId = auth.user.id;
    expect(await api.getWorkspaces()).toEqual([]);
    const workspace = await api.createReviewWorkspace("Isolated Concurrent Review", slug);
    workspaceId = workspace.id;
    expect(workspace.slug).toBe(slug);
    await api.markUserOnboarded();
    const issue = await api.createIssue("Isolated concurrent review acceptance");
    const secondPage = await secondContext.newPage();
    const pages = [page, secondPage];
    const base = process.env.NEXT_PUBLIC_API_URL!;
    const headers = { Authorization: `Bearer ${api.getToken()}`, "X-Workspace-ID": workspaceId };
    const issueURL = `/${slug}/issues/${issue.id}`;
    for (const client of pages) {
      await client.addInitScript((token) => {
        localStorage.setItem("multica_token", token!);
        localStorage.setItem("multica:chat:isOpen", "false");
      }, api.getToken());
      await client.goto(issueURL);
      await client.getByText("Evidence and review", { exact: true }).click();
      await expect(client.getByText("No evidence submitted yet.", { exact: true })).toBeVisible();
    }
    const submitEvidence = async (version: string) => {
      await page.getByLabel("Evidence reference", { exact: true }).fill(`https://example.test/concurrent/${run}`);
      await page.getByLabel("Version", { exact: true }).fill(version);
      await page.getByLabel("Source", { exact: true }).fill("manual-acceptance");
      const saved = page.waitForResponse((r) => r.url().endsWith(`/issues/${issue.id}/evidence`) && r.request().method() === "POST");
      await page.getByRole("button", { name: "Submit evidence", exact: true }).click();
      const response = await saved;
      expect(response.ok()).toBeTruthy();
      return await response.json() as { id: string; version: string; issue_revision: number };
    };
    const first = await submitEvidence("concurrent-v1");
    await secondPage.reload();
    await secondPage.getByText("Evidence and review", { exact: true }).click();
    for (const client of pages) {
      await expect(client.locator(`#evidence-${first.id}`).getByRole("button", { name: "Submit decision", exact: true })).toBeVisible();
    }
    const payloads = ["First client review", "Second client review"].map((reason) => ({
      evidence_id: first.id, issue_revision: first.issue_revision, version: first.version,
      conclusion: "confirmed", reason, client_request_id: crypto.randomUUID(),
    }));
    const responses = await Promise.all(pages.map((client, i) => client.request.post(`${base}/api/issues/${issue.id}/review-decisions`, { headers, data: payloads[i] })));
    expect(responses.map((response) => response.status()).sort()).toEqual([201, 409]);
    const winner = responses.findIndex((response) => response.status() === 201);
    for (const client of pages) {
      await client.reload();
      await client.getByText("Evidence and review", { exact: true }).click();
      const card = client.locator(`#evidence-${first.id}`);
      await expect(card.getByText(payloads[winner].reason, { exact: true })).toBeVisible();
      await expect(card.getByRole("button", { name: "Submit decision", exact: true })).toHaveCount(0);
    }
    const second = await submitEvidence("offline-v2");
    await secondPage.reload();
    await secondPage.getByText("Evidence and review", { exact: true }).click();
    await expect(secondPage.locator(`#evidence-${second.id}`).getByRole("button", { name: "Submit decision", exact: true })).toBeVisible();
    await secondContext.setOffline(true);
    const offlineReadFailed = await secondPage.evaluate(async (url) => {
      try { await fetch(url, { cache: "no-store" }); return false; }
      catch { return true; }
    }, `${base}/health`);
    expect(offlineReadFailed).toBeTruthy();
    const decided = await page.request.post(`${base}/api/issues/${issue.id}/review-decisions`, {
      headers,
      data: { evidence_id: second.id, issue_revision: second.issue_revision, version: second.version, conclusion: "partially_confirmed", reason: "Reviewed while other client was offline", client_request_id: crypto.randomUUID() },
    });
    expect(decided.status()).toBe(201);
    await secondContext.setOffline(false);
    await secondPage.reload();
    await secondPage.getByText("Evidence and review", { exact: true }).click();
    const recovered = secondPage.locator(`#evidence-${second.id}`);
    await expect(recovered.getByText("Reviewed while other client was offline", { exact: true })).toBeVisible();
    await expect(recovered.getByRole("button", { name: "Submit decision", exact: true })).toHaveCount(0);
    const decisions = await secondPage.request.get(`${base}/api/issues/${issue.id}/review-decisions`, { headers });
    expect(decisions.ok()).toBeTruthy();
    const rows = (await decisions.json()).decisions as { evidence_id: string; conclusion: string; reason: string }[];
    expect(rows).toHaveLength(2);
    expect(rows.filter((row) => row.evidence_id === first.id)).toEqual([expect.objectContaining({ reason: payloads[winner].reason, conclusion: "confirmed" })]);
    expect(rows.filter((row) => row.evidence_id === second.id)).toEqual([expect.objectContaining({ conclusion: "partially_confirmed" })]);
    const reminders = await secondPage.request.get(`${base}/api/inbox`, { headers });
    expect(reminders.ok()).toBeTruthy();
    expect((await reminders.json()).filter((item: { issue_id: string; type: string }) => item.issue_id === issue.id && item.type === "review_requested")).toHaveLength(0);
    const archived = await secondPage.request.get(`${base}/api/inbox/archived`, { headers });
    expect(archived.ok()).toBeTruthy();
    expect((await archived.json()).some((item: { issue_id: string; details: { evidence_id: string } }) => item.issue_id === issue.id && item.details.evidence_id === second.id)).toBeTruthy();
  } finally {
    await secondContext.close();
    if (workspaceId) {
      await api.cleanupReviewWorkspace();
      expect((await api.getWorkspaces()).some((w) => w.id === workspaceId)).toBeFalsy();
    }
    if (userId) await api.deleteIsolatedReviewAccount(userId);
  }
});
