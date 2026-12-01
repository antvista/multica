import { test, expect } from "@playwright/test";
import { TestApiClient } from "./fixtures";

test("only the designated human reviewer can decide and read access stays workspace scoped", async ({ page, browser, baseURL }) => {
  test.skip(process.env.MULTICA_RUN_REVIEW_ACCEPTANCE !== "1", "Requires explicit isolated deployed-data authorization");
  const owner = new TestApiClient();
  const reviewer = new TestApiClient();
  const outsider = new TestApiClient();
  const accounts: { api: TestApiClient; userId: string }[] = [];
  const reviewerContext = await browser.newContext({ baseURL });
  let workspaceCreated = false;
  let otherWorkspaceCreated = false;
  try {
    const identities = [];
    for (const [api, name] of [[owner, "Evidence Owner"], [reviewer, "Designated Reviewer"], [outsider, "Unrelated Reviewer"]] as const) {
      const auth = await api.loginNewReviewAccount(`e2e-review-${crypto.randomUUID()}@multica.ai`, name);
      accounts.push({ api, userId: auth.user.id });
      expect(await api.getWorkspaces()).toEqual([]);
      identities.push(auth.user.id as string);
    }
    const workspace = await owner.createReviewWorkspace("Isolated Review Permission", `e2e-review-${crypto.randomUUID()}`);
    workspaceCreated = true;
    const otherWorkspace = await outsider.createReviewWorkspace("Unrelated Review Permission", `e2e-review-${crypto.randomUUID()}`);
    otherWorkspaceCreated = true;
    const memberId = await owner.addMemberByEmail(reviewer.getEmail());
    expect(memberId).toEqual(expect.any(String));
    expect((await reviewer.getWorkspaces()).map((entry) => entry.id)).toEqual([workspace.id]);
    reviewer.setWorkspaceId(workspace.id);
    reviewer.setWorkspaceSlug(workspace.slug);
    await owner.markUserOnboarded();
    await reviewer.markUserOnboarded();
    const issue = await owner.createIssue("Designated reviewer permission acceptance");
    await page.addInitScript((token) => {
      localStorage.setItem("multica_token", token!);
      localStorage.setItem("multica:chat:isOpen", "false");
    }, owner.getToken());
    await page.goto(`/${workspace.slug}/issues/${issue.id}`);
    await page.getByText("Evidence and review", { exact: true }).click();
    await expect(page.getByText("No evidence submitted yet.", { exact: true })).toBeVisible();
    await page.getByLabel("Evidence reference", { exact: true }).fill(`https://example.test/permissions/${issue.id}`);
    await page.getByLabel("Version", { exact: true }).fill("permission-v1");
    await page.getByLabel("Source", { exact: true }).fill("manual-acceptance");
    await page.getByRole("combobox", { name: "Reviewer", exact: true }).selectOption(identities[1]!);
    const saved = page.waitForResponse((r) => r.url().endsWith(`/issues/${issue.id}/evidence`) && r.request().method() === "POST");
    await page.getByRole("button", { name: "Submit evidence", exact: true }).click();
    const evidenceResponse = await saved;
    expect(evidenceResponse.status()).toBe(201);
    const evidence = await evidenceResponse.json() as { id: string; reviewer_id: string; issue_revision: number; version: string };
    expect(evidence.reviewer_id).toBe(identities[1]);
    const ownerCard = page.locator(`#evidence-${evidence.id}`);
    await expect(ownerCard).toBeVisible();
    await expect(ownerCard.getByRole("button", { name: "Submit decision", exact: true })).toHaveCount(0);
    const apiURL = process.env.NEXT_PUBLIC_API_URL!;
    const headersFor = (api: TestApiClient, workspaceId = workspace.id) => ({ Authorization: `Bearer ${api.getToken()}`, "X-Workspace-ID": workspaceId });
    const payload = { evidence_id: evidence.id, issue_revision: evidence.issue_revision, version: evidence.version, conclusion: "confirmed", reason: "Reviewed by the assigned human", client_request_id: crypto.randomUUID() };
    const deniedOwner = await page.request.post(`${apiURL}/api/issues/${issue.id}/review-decisions`, { headers: headersFor(owner), data: payload });
    expect(deniedOwner.status()).toBe(403);
    expect(await deniedOwner.json()).toMatchObject({ error: "only the designated reviewer may decide" });
    for (const scope of [workspace.id, otherWorkspace.id]) {
      for (const endpoint of ["evidence", "review-decisions"]) {
        const read = await page.request.get(`${apiURL}/api/issues/${issue.id}/${endpoint}`, { headers: headersFor(outsider, scope) });
        expect(read.status()).toBe(404);
        const body = await read.json();
        expect(body).toHaveProperty("error");
        expect(body.evidence).toBeUndefined();
        expect(body.decisions).toBeUndefined();
      }
      const write = await page.request.post(`${apiURL}/api/issues/${issue.id}/review-decisions`, { headers: headersFor(outsider, scope), data: payload });
      expect(write.status()).toBe(404);
    }
    const decisionsBefore = await page.request.get(`${apiURL}/api/issues/${issue.id}/review-decisions`, { headers: headersFor(owner) });
    expect(decisionsBefore.ok()).toBeTruthy();
    expect((await decisionsBefore.json()).decisions).toEqual([]);
    const ownerInbox = await page.request.get(`${apiURL}/api/inbox`, { headers: headersFor(owner) });
    expect(ownerInbox.ok()).toBeTruthy();
    expect((await ownerInbox.json()).some((item: { issue_id: string; type: string }) => item.issue_id === issue.id && item.type === "review_requested")).toBeFalsy();
    const reviewerInbox = await page.request.get(`${apiURL}/api/inbox`, { headers: headersFor(reviewer) });
    expect(reviewerInbox.ok()).toBeTruthy();
    const reminders = (await reviewerInbox.json()).filter((item: { issue_id: string; type: string }) => item.issue_id === issue.id && item.type === "review_requested");
    expect(reminders).toHaveLength(1);
    expect(reminders[0].details.evidence_id).toBe(evidence.id);
    const reviewerPage = await reviewerContext.newPage();
    await reviewerPage.addInitScript((token) => {
      localStorage.setItem("multica_token", token!);
      localStorage.setItem("multica:chat:isOpen", "false");
    }, reviewer.getToken());
    await reviewerPage.goto(`/${workspace.slug}/issues/${issue.id}`);
    await reviewerPage.getByText("Evidence and review", { exact: true }).click();
    const reviewerCard = reviewerPage.locator(`#evidence-${evidence.id}`);
    await expect(reviewerCard.getByRole("button", { name: "Submit decision", exact: true })).toBeVisible();
    await reviewerCard.getByRole("combobox", { name: "Conclusion", exact: true }).selectOption("confirmed");
    await reviewerCard.getByRole("textbox", { name: "Reason", exact: true }).fill(payload.reason);
    const decided = reviewerPage.waitForResponse((r) => r.url().endsWith(`/issues/${issue.id}/review-decisions`) && r.request().method() === "POST");
    await reviewerCard.getByRole("button", { name: "Submit decision", exact: true }).click();
    expect((await decided).status()).toBe(201);
    await page.reload();
    await page.getByText("Evidence and review", { exact: true }).click();
    await expect(ownerCard.getByText(payload.reason, { exact: true })).toBeVisible();
    const decisionsAfter = await page.request.get(`${apiURL}/api/issues/${issue.id}/review-decisions`, { headers: headersFor(owner) });
    expect(decisionsAfter.ok()).toBeTruthy();
    expect((await decisionsAfter.json()).decisions).toEqual([expect.objectContaining({ evidence_id: evidence.id, actor_id: identities[1], conclusion: "confirmed" })]);
    const archived = await page.request.get(`${apiURL}/api/inbox/archived`, { headers: headersFor(reviewer) });
    expect(archived.ok()).toBeTruthy();
    expect((await archived.json()).some((item: { id: string }) => item.id === reminders[0].id)).toBeTruthy();
    await owner.removeMember(memberId);
    const revokedRead = await page.request.get(`${apiURL}/api/issues/${issue.id}/evidence`, { headers: headersFor(reviewer) });
    expect(revokedRead.status()).toBe(404);
    const revokedDecisions = await page.request.get(`${apiURL}/api/issues/${issue.id}/review-decisions`, { headers: headersFor(reviewer) });
    expect(revokedDecisions.status()).toBe(404);
    const revokedWrite = await page.request.post(`${apiURL}/api/issues/${issue.id}/review-decisions`, { headers: headersFor(reviewer), data: payload });
    expect(revokedWrite.status()).toBe(404);
  } finally {
    const cleanupErrors: unknown[] = [];
    const attempt = async (action: () => Promise<unknown>) => {
      try { await action(); } catch (error) { cleanupErrors.push(error); }
    };
    await attempt(() => reviewerContext.close());
    await attempt(() => page.close());
    if (workspaceCreated) await attempt(() => owner.cleanupReviewWorkspace());
    if (otherWorkspaceCreated) await attempt(() => outsider.cleanupReviewWorkspace());
    for (const { api, userId } of accounts) await attempt(() => api.deleteIsolatedReviewAccount(userId));
    if (cleanupErrors.length) throw new AggregateError(cleanupErrors, "Isolated permission acceptance cleanup failed");
  }
});
