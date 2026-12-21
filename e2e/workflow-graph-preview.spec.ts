import { test, expect } from "@playwright/test";
import { TestApiClient } from "./fixtures";

test("native workflow editor preserves independent graph definitions and manual fork/join history", async ({ page }, testInfo) => {
  test.skip(process.env.MULTICA_RUN_REVIEW_ACCEPTANCE !== "1", "Requires isolated deployed-data authorization");
  test.setTimeout(90000);
  page.setDefaultTimeout(10000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  const api = new TestApiClient();
  const unique = crypto.randomUUID();
  const slug = `e2e-review-${unique}`;
  let userId: string | undefined;
  let workspaceId: string | undefined;
  let primaryError: unknown;
  let failed = false;
  const pageErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  try {
    const auth = await api.loginNewReviewAccount(`e2e-review-${unique}@multica.ai`, "Workflow Diagram Acceptance");
    userId = auth.user.id;
    expect(await api.getWorkspaces()).toEqual([]);
    const workspace = await api.createReviewWorkspace("Workflow Diagram Acceptance", slug);
    workspaceId = workspace.id;
    await api.markUserOnboarded();
    const base = process.env.NEXT_PUBLIC_API_URL!;
    const headers = { Authorization: `Bearer ${api.getToken()}`, "X-Workspace-ID": workspace.id };
    await page.addInitScript(token => {
      if (window.top !== window) return;
      localStorage.setItem("multica_token", token!);
      localStorage.setItem("multica:chat:isOpen", "false");
    }, api.getToken());
    await page.goto(`/${slug}/settings?tab=workflows&workflow=new&template=delivery`);
    const graphRequests: string[] = [];
    page.on("request", request => {
      const pathname = new URL(request.url()).pathname;
      if (pathname.endsWith("/graph") || pathname.endsWith("/graph-preview")) graphRequests.push(pathname);
    });
    const verifyNativeEditor = async () => {
      await expect(page.getByRole("region", { name: "Workflow configuration preview", exact: true })).toHaveCount(0);
      await expect(page.getByText("Conditional and parallel workflow", { exact: true })).toHaveCount(0);
      await expect(page.locator("iframe.mermaid-diagram-frame")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Add step", exact: true })).toBeVisible();
    };
    await verifyNativeEditor();
    await page.getByRole("button", { name: "Add step", exact: true }).click();
    await page.getByRole("menuitem", { name: "New status…", exact: true }).click();
    await page.getByPlaceholder("Status name", { exact: true }).fill("Release validation");
    await page.getByPlaceholder("Status name", { exact: true }).press("Enter");
    await expect(page.getByRole("heading", { name: "Release validation", exact: true })).toBeVisible();
    await page.getByRole("radio", { name: /Hand to a member/ }).click();
    await page.getByRole("button", { name: "Choose a member", exact: true }).click();
    await page.getByText("Project lead", { exact: true }).last().click();
    await page.getByRole("textbox", { name: "Name", exact: true }).fill(`Flow ${unique}`);
    const created = page.waitForResponse(r => new URL(r.url()).pathname === "/api/issue-workflows" && r.request().method() === "POST");
    await page.getByRole("button", { name: "Create", exact: true }).click();
    const createdResponse = await created;
    expect(createdResponse.status()).toBe(201);
    const workflow = await createdResponse.json() as { id: string };
    const graph = { version: 1, entry: "start", nodes: [
      { id: "start", type: "start", next: ["priority"] },
      { id: "priority", type: "condition", cases: [{ when: { path: "input.score", op: "gte", value: 10 }, target: "parallel" }], default: "simple" },
      { id: "parallel", type: "fork", next: ["build", "review"] },
      { id: "build", type: "task", label: "Build", next: ["join"] },
      { id: "review", type: "task", label: "Review", next: ["join"] },
      { id: "join", type: "join", next: ["end"] },
      { id: "simple", type: "task", label: "Simple delivery", next: ["end"] },
      { id: "end", type: "end" },
    ] };
    const seeded = await page.request.put(`${base}/api/issue-workflows/${workflow.id}/graph`, { headers, data: { graph, expected_version: 0 } });
    expect(seeded.status()).toBe(200);
    await page.getByRole("textbox", { name: "Name", exact: true }).fill(`Native Flow ${unique}`);
    const saved = page.waitForResponse(r => new URL(r.url()).pathname === `/api/issue-workflows/${workflow.id}` && r.request().method() === "PATCH");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    expect((await saved).status()).toBe(200);
    await page.reload();
    await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(`Native Flow ${unique}`);
    await verifyNativeEditor();
    expect(graphRequests).toEqual([]);
    const graphRead = await page.request.get(`${base}/api/issue-workflows/${workflow.id}/graph`, { headers });
    expect(graphRead.ok()).toBeTruthy();
    const definition = await graphRead.json();
    expect(definition.version).toBe(1);
    expect(definition.graph).toEqual(graph);
    const screenshot = testInfo.outputPath("native-workflow-editor.png");
    await page.screenshot({ path: screenshot, fullPage: true });
    await testInfo.attach("native-workflow-editor", { path: screenshot, contentType: "image/png" });
    const project = await api.createProject(`Flow project ${unique}`, { workflow_id: workflow.id });
    const issue = await api.createIssue("Flow acceptance issue", { project_id: project.id, status: "todo" });
    const verifyNoAgent = async () => {
      const response = await page.request.get(`${base}/api/issues/${issue.id}/task-runs`, { headers });
      expect(response.ok()).toBeTruthy();
      expect(await response.json()).toEqual([]);
      const issueResponse = await page.request.get(`${base}/api/issues/${issue.id}`, { headers });
      expect(issueResponse.ok()).toBeTruthy();
      expect((await issueResponse.json()).status).toBe("todo");
    };
    const simulate = async (input: string, mocks: string) => {
      const result = await page.request.post(`${base}/api/issue-workflows/graph-preview`, { headers, data: { graph, input: JSON.parse(input), mock_results: JSON.parse(mocks) } });
      expect(result.status()).toBe(200);
      const data = await result.json();
      expect(data.preview).toBe(true);
      return data.state;
    };
    const partial = await simulate('{"score":12}', '{"build":{"output":{"ok":true}}}');
    expect(partial.nodes.build.status).toBe("succeeded");
    expect(partial.nodes.review.status).toBe("ready");
    expect(partial.nodes.join.status).toBe("pending");
    expect((await simulate('{"score":12}', '{"build":{"output":{}},"review":{"output":{"approved":true}}}')).status).toBe("succeeded");
    const failed = await simulate('{"score":12}', '{"build":{"output":{}},"review":{"error":"needs verification"}}');
    expect(failed.status).toBe("blocked");
    expect(failed.nodes.join.status).toBe("pending");
    const defaultRoute = await simulate('{"score":1}', '{}');
    expect(defaultRoute.nodes.simple.status).toBe("ready");
    expect(defaultRoute.nodes.build.status).toBe("skipped");
    const emptyRuns = await page.request.get(`${base}/api/issues/${issue.id}/workflow-runs`, { headers });
    expect(emptyRuns.ok()).toBeTruthy();
    expect((await emptyRuns.json()).runs).toEqual([]);
    await verifyNoAgent();
    await page.goto(`/${slug}/issues/${issue.id}`);
    await page.getByText("Conditional and parallel workflow", { exact: true }).click();
    await page.getByLabel("Run input JSON", { exact: true }).fill('{"score":12}');
    const started = page.waitForResponse(r => new URL(r.url()).pathname === `/api/issues/${issue.id}/workflow-runs` && r.request().method() === "POST");
    await page.getByRole("button", { name: "Start graph run", exact: true }).click();
    expect((await started).status()).toBe(201);
    const act = async (id: string, name: string) => {
      const response = page.waitForResponse(r => new URL(r.url()).pathname.endsWith("/actions") && r.request().method() === "POST");
      await page.getByTestId(`graph-node-${id}`).getByRole("button", { name, exact: true }).click();
      const result = await response;
      expect(result.status()).toBe(200);
      return await result.json();
    };
    await act("build", "Begin node");
    const parallel = await act("review", "Begin node");
    expect(parallel.state.nodes.build.status).toBe("running");
    expect(parallel.state.nodes.review.status).toBe("running");
    await act("build", "Complete node");
    await page.getByTestId("graph-node-review").getByLabel("Review: Failure reason", { exact: true }).fill("manual failure check");
    expect((await act("review", "Mark failed")).state.status).toBe("blocked");
    await page.reload();
    await page.getByText("Conditional and parallel workflow", { exact: true }).click();
    const retried = await act("review", "Retry failed node");
    expect(retried.state.nodes.review.attempt).toBe(2);
    expect(retried.state.nodes.build.attempt).toBe(1);
    await act("review", "Begin node");
    const finished = await act("review", "Complete node");
    expect(finished.state.status).toBe("succeeded");
    expect(finished.state.nodes.join.status).toBe("succeeded");
    await expect(page.locator("iframe.mermaid-diagram-frame").first().contentFrame().locator("svg")).toContainText("Succeeded");
    await verifyNoAgent();
    expect(pageErrors).toEqual([]);
    await testInfo.attach("workflow-graph-acceptance", { body: JSON.stringify({ workspaceId: workspace.id, issueId: issue.id, workflowId: workflow.id, input: { score: 12 }, simulatedPartial: partial, persistedRunId: finished.id, finalRevision: finished.revision, finalStatus: finished.state.status, pageErrors }), contentType: "application/json" });
  } catch (error) {
    failed = true;
    primaryError = error;
    throw error;
  } finally {
    const errors: unknown[] = [];
    const cleanup = async (action: () => Promise<unknown>) => { try { await action(); } catch (error) { errors.push(error); } };
    await cleanup(() => page.close());
    if (workspaceId) await cleanup(() => api.cleanupReviewWorkspace());
    if (userId) await cleanup(() => api.deleteIsolatedReviewAccount(userId!));
    if (errors.length) throw new AggregateError(failed ? [primaryError, ...errors] : errors, "Workflow graph acceptance or cleanup failed");
  }
});
