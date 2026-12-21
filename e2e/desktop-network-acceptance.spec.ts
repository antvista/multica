import { test as base, expect } from "@playwright/test";
import { TestApiClient } from "./fixtures";

const test = base.extend<{ isolated: { api: TestApiClient; slug: string; workspaceId: string; userId: string; issueId: string; issueTitle: string; projectTitle: string } }>({
  isolated: async ({ page }, use) => {
    const api = new TestApiClient();
    const run = crypto.randomUUID();
    const slug = `e2e-review-${run}`;
    let userId: string | undefined;
    let workspaceId: string | undefined;
    try {
      const auth = await api.loginNewReviewAccount(`e2e-review-${run}@multica.ai`, "Desktop Network Acceptance");
      userId = auth.user.id;
      expect(await api.getWorkspaces()).toEqual([]);
      const workspace = await api.createReviewWorkspace("Isolated Desktop Network", slug);
      workspaceId = workspace.id;
      expect(workspace.slug).toBe(slug);
      await api.markUserOnboarded();
      const projectTitle = `Network project ${run}`;
      const project = await api.createProject(projectTitle);
      const issueTitle = `Network task ${run}`;
      const issue = await api.createIssue(issueTitle, { project_id: project.id });
      expect(issue.id).toEqual(expect.any(String));
      await page.addInitScript((token) => {
        localStorage.setItem("multica_token", token!);
        localStorage.setItem("multica:chat:isOpen", "false");
      }, api.getToken());
      await use({ api, slug, workspaceId: workspace.id, userId: auth.user.id, issueId: issue.id, issueTitle, projectTitle });
    } finally {
      const errors: unknown[] = [];
      const attempt = async (action: () => Promise<unknown>) => {
        try { await action(); } catch (error) { errors.push(error); }
      };
      await attempt(() => page.close());
      if (workspaceId) await attempt(() => api.cleanupReviewWorkspace());
      if (userId) {
        const createdUserId = userId;
        await attempt(() => api.deleteIsolatedReviewAccount(createdUserId));
      }
      if (errors.length) throw new AggregateError(errors, "Isolated desktop network cleanup failed");
    }
  },
});

test.use({ viewport: { width: 1440, height: 900 } });
test.beforeEach(() => {
  test.skip(process.env.MULTICA_RUN_REVIEW_ACCEPTANCE !== "1", "Requires explicit isolated deployed-data authorization");
});

test("desktop task and project lists reload under measured network throttling", async ({ page, isolated }, testInfo) => {
  test.setTimeout(120000);
  const { api, slug, issueTitle, projectTitle } = isolated;
  const rows = await api.seedTableIssues(Array.from({ length: 99 }, (_, index) => ({ title: `Network seeded task ${index}`, status: "backlog" })));
  expect(rows).toHaveLength(99);
  for (let index = 0; index < 9; index++) await api.createProject(`Network seeded project ${index}`);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`/${slug}/issues`);
  await expect(page.getByText(issueTitle, { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "Board", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Table", exact: true }).click();
  await expect(page.getByRole("button", { name: "Table", exact: true })).toBeVisible();
  await expect(page.getByText(/^Network seeded task \d+$/, { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "Group", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Status", exact: true }).click();
  await expect(page.getByRole("button", { name: "Group: Status", exact: true })).toBeVisible();
  await page.goto(`/${slug}/projects`);
  await expect(page.getByText(projectTitle, { exact: true }).first()).toBeVisible();
  const cdp = await page.context().newCDPSession(page);
  const network = { offline: false, latency: 150, downloadThroughput: 256 * 1024, uploadThroughput: 128 * 1024, connectionType: "cellular3g" } as const;
  const samples: { list: string; visit: number; navigationToReadyMs: number; apiRequests: number; apiMethods: Record<string, number>; total: number }[] = [];
  try {
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions", network);
    for (let visit = 1; visit <= 5; visit++) {
      for (const list of ["issues", "projects"]) {
        let apiRequests = 0;
        const apiMethods: Record<string, number> = {};
        const count = (request: { url(): string; method(): string }) => {
          if (!new URL(request.url()).pathname.startsWith("/api/")) return;
          apiRequests++;
          apiMethods[request.method()] = (apiMethods[request.method()] ?? 0) + 1;
        };
        const responsePromise = page.waitForResponse((response) => {
          const path = new URL(response.url()).pathname;
          return response.ok() && path === (list === "issues" ? "/api/issues/table/groups" : "/api/projects");
        }, { timeout: 30000 });
        page.on("request", count);
        const start = performance.now();
        try {
          const navigation = await page.goto(`/${slug}/${list}`, { waitUntil: "domcontentloaded" });
          expect(navigation?.status()).toBe(200);
          const data = await (await responsePromise).json();
          const total = data.total;
          expect(total).toBe(list === "issues" ? 100 : 10);
          if (list === "projects") expect(data.projects).toHaveLength(10);
          if (list === "issues") {
            await expect(page.getByRole("button", { name: "Table", exact: true })).toBeVisible();
            await expect(page.getByText(/^Network seeded task \d+$/, { exact: true }).first()).toBeVisible({ timeout: 15000 });
          } else {
            await expect(page.getByText(projectTitle, { exact: true }).first()).toBeVisible({ timeout: 15000 });
          }
          samples.push({ list, visit, navigationToReadyMs: Math.round(performance.now() - start), apiRequests, apiMethods, total });
        } finally {
          page.off("request", count);
        }
      }
    }
    expect(errors).toEqual([]);
    const summaries = ["issues", "projects"].map((list) => {
      const values = samples.filter((sample) => sample.list === list).map((sample) => sample.navigationToReadyMs).sort((a, b) => a - b);
      return { list, sampleCount: values.length, sampleP90Ms: values[Math.ceil(values.length * 0.9) - 1] };
    });
    await testInfo.attach("desktop-network-list-samples", {
      body: JSON.stringify({ viewport: "1440x900", network, fixture: { tasks: 100, projects: 10 }, samples, summaries, limitation: "Warm browser assets, full-document reloads, five samples per list. Sample P90 only; not a production SLO or representative business workload. Request counts stop at visible readiness." }, null, 2),
      contentType: "application/json",
    });
  } finally {
    await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await cdp.detach();
  }
});

test("desktop review GET failure blocks writes and retry recovers without a document reload", async ({ page, isolated }, testInfo) => {
  const { api, slug, workspaceId, issueId } = isolated;
  const apiURL = process.env.NEXT_PUBLIC_API_URL!;
  const headers = { Authorization: `Bearer ${api.getToken()}`, "X-Workspace-ID": workspaceId };
  const issueResponse = await page.request.get(`${apiURL}/api/issues/${issueId}`, { headers });
  expect(issueResponse.ok()).toBeTruthy();
  const issue = await issueResponse.json();
  const evidenceResponse = await page.request.post(`${apiURL}/api/issues/${issueId}/evidence`, {
    headers, data: { issue_revision: issue.revision, kind: "test_report", source: "network-acceptance", reference: `https://example.test/network/${issueId}`, version: "network-v1", collected_at: new Date().toISOString(), reviewer_id: isolated.userId, client_request_id: crypto.randomUUID() },
  });
  expect(evidenceResponse.status()).toBe(201);
  const evidence = await evidenceResponse.json() as { id: string };
  let failed = true;
  let failureCount = 0;
  let retryEntered = false;
  let releaseRetry!: () => void;
  const gate = new Promise<void>((resolve) => { releaseRetry = resolve; });
  let decisionPosts = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === `/api/issues/${issueId}/review-decisions`) decisionPosts++;
  });
  await page.route(`**/api/issues/${issueId}/review-decisions`, async (route) => {
    if (route.request().method() !== "GET") { await route.continue(); return; }
    if (failed) {
      failureCount++;
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Injected test-only read outage" }) });
      return;
    }
    const response = await route.fetch({ maxRetries: 0 });
    retryEntered = true;
    await gate;
    await route.fulfill({ response });
  });
  try {
    await page.goto(`/${slug}/issues/${issueId}`);
    await page.getByText("Evidence and review", { exact: true }).click();
    const marker = await page.evaluate(() => {
      document.documentElement.dataset.networkAcceptanceDocument = crypto.randomUUID();
      return document.documentElement.dataset.networkAcceptanceDocument;
    });
    const alert = page.getByRole("alert").filter({ hasText: "Could not load evidence and review." });
    await expect(alert).toBeVisible({ timeout: 20000 });
    const retry = alert.getByRole("button", { name: "Retry", exact: true });
    await expect(retry).toBeEnabled();
    await expect(page.getByLabel("Evidence reference", { exact: true })).toBeDisabled();
    const card = page.locator(`#evidence-${evidence.id}`);
    const conclusion = card.getByRole("combobox", { name: "Conclusion", exact: true });
    await expect(conclusion).toBeDisabled();
    expect(decisionPosts).toBe(0);
    failed = false;
    await retry.click();
    await expect.poll(() => retryEntered).toBeTruthy();
    await expect(retry).toHaveCount(0);
    await expect(page.getByLabel("Evidence reference", { exact: true })).toBeDisabled();
    await expect(conclusion).toBeDisabled();
    expect(decisionPosts).toBe(0);
    releaseRetry();
    await expect(alert).toHaveCount(0);
    await expect(page.getByLabel("Evidence reference", { exact: true })).toBeEditable();
    await expect(conclusion).toBeEnabled();
    expect(await page.evaluate(() => document.documentElement.dataset.networkAcceptanceDocument)).toBe(marker);
    await conclusion.selectOption("confirmed");
    await card.getByRole("textbox", { name: "Reason", exact: true }).fill("Read outage recovered before human review");
    const decided = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith(`/issues/${issueId}/review-decisions`));
    await card.getByRole("button", { name: "Submit decision", exact: true }).click();
    expect((await decided).status()).toBe(201);
    await expect(card.getByText("Read outage recovered before human review", { exact: true })).toBeVisible();
    expect(decisionPosts).toBe(1);
    await testInfo.attach("desktop-review-read-recovery", { body: JSON.stringify({ injectedStatus: 503, failureCount, retryEntered, decisionPosts, documentUnchanged: true }), contentType: "application/json" });
  } finally {
    releaseRetry();
  }
});
