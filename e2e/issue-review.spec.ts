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
