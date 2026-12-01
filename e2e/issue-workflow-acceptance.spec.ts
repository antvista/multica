import { test, expect } from "@playwright/test";
import { TestApiClient } from "./fixtures";
import { normalizeIssueStatusCategory } from "../packages/core/issues/config/status";

interface Workflow {
  id: string;
  workspace_id: string;
  steps: { status_key: string; handler: { type: string } }[];
}

for (const scenario of [
  { template: "delivery", name: "Delivery", customStages: ["QA"] },
  { template: "incident", name: "Incident response", customStages: ["Needs mitigation", "Verify recovery"] },
]) {
  test(`${scenario.template} project keeps workflow stages, human conclusions and execution attempts separate`, async ({ page }) => {
    test.skip(process.env.MULTICA_RUN_REVIEW_ACCEPTANCE !== "1", "Requires explicit isolated deployed-data authorization");
    const api = new TestApiClient();
    const run = crypto.randomUUID();
    const slug = `e2e-review-${run}`;
    let userId: string | undefined;
    let workspaceId: string | undefined;
    try {
      const auth = await api.loginNewReviewAccount(`e2e-review-${run}@multica.ai`, "Workflow Acceptance Owner");
      userId = auth.user.id;
      expect(await api.getWorkspaces()).toEqual([]);
      const workspace = await api.createReviewWorkspace("Isolated Workflow Acceptance", slug);
      workspaceId = workspace.id;
      expect(workspace.slug).toBe(slug);
      await api.markUserOnboarded();
      const base = process.env.NEXT_PUBLIC_API_URL!;
      const headers = { Authorization: `Bearer ${api.getToken()}`, "X-Workspace-ID": workspace.id };
      await page.addInitScript((token) => {
        localStorage.setItem("multica_token", token!);
        localStorage.setItem("multica:chat:isOpen", "false");
      }, api.getToken());
      await page.goto(`/${slug}/settings?tab=workflows&workflow=new&template=${scenario.template}`);
      await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(scenario.name);
      await page.getByRole("textbox", { name: "Name", exact: true }).fill(`${scenario.name} ${run}`);
      const created = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/issue-workflows" && r.request().method() === "POST");
      await page.getByRole("button", { name: "Create", exact: true }).click();
      const workflowResponse = await created;
      expect(workflowResponse.status()).toBe(201);
      const workflow = await workflowResponse.json() as Workflow;
      expect(workflow.id).toEqual(expect.any(String));
      expect(workflow.workspace_id).toBe(workspace.id);
      expect(workflow.steps.every((step) => step.handler.type === "none")).toBeTruthy();
      const catalog = await page.request.get(`${base}/api/issue-statuses`, { headers });
      expect(catalog.ok()).toBeTruthy();
      const statuses = (await catalog.json()).statuses as { key: string; name: string; category: string }[];
      const customKeys = scenario.customStages.map((name) => {
        const status = statuses.find((entry) => entry.name === name);
        expect(status, `Template stage ${name} must exist`).toBeDefined();
        expect(normalizeIssueStatusCategory(status!.category)).toBe("started");
        return status!.key;
      });
      expect(workflow.steps.map((step) => step.status_key)).toEqual([
        "backlog", "todo", "in_progress", "in_review", ...customKeys, "blocked", "done", "cancelled",
      ]);
      const handoff = await page.request.put(`${base}/api/issue-workflows/${workflow.id}/handoffs/in_review`, {
        headers, data: { handler: { type: "member", id: userId }, back_status_key: "in_progress" },
      });
      expect(handoff.ok()).toBeTruthy();
      const project = await api.createProject(`Isolated ${scenario.template} project ${run}`, { workflow_id: workflow.id });
      const projectResponse = await page.request.get(`${base}/api/projects/${project.id}`, { headers });
      expect(projectResponse.ok()).toBeTruthy();
      expect((await projectResponse.json()).workflow_id).toBe(workflow.id);
      const issue = await api.createIssue(`Isolated ${scenario.template} task`, { project_id: project.id, status: "todo" });
      expect(issue.id).toEqual(expect.any(String));
      expect(issue.project_id).toBe(project.id);
      expect(issue.status).toBe("todo");
      const currentIssue = async () => {
        const response = await page.request.get(`${base}/api/issues/${issue.id}`, { headers });
        expect(response.ok()).toBeTruthy();
        return await response.json() as { status: string; revision: number; assignee_type: string; assignee_id: string };
      };
      const verifyNoRuns = async () => {
        const response = await page.request.get(`${base}/api/issues/${issue.id}/task-runs`, { headers });
        expect(response.ok()).toBeTruthy();
        expect(await response.json()).toEqual([]);
      };
      const move = async (status: string) => {
        const response = await page.request.put(`${base}/api/issues/${issue.id}`, { headers, data: { status, suppress_run: true } });
        expect(response.ok(), `Move to ${status}: ${response.status()}`).toBeTruthy();
        expect((await currentIssue()).status).toBe(status);
        await verifyNoRuns();
      };
      await verifyNoRuns();
      await move("in_progress");
      await move("in_review");
      const assigned = await currentIssue();
      expect(assigned.assignee_type).toBe("member");
      expect(assigned.assignee_id).toBe(userId);
      await page.goto(`/${slug}/issues/${issue.id}`);
      await page.getByText("Evidence and review", { exact: true }).click();
      await expect(page.getByText("No evidence submitted yet.", { exact: true })).toBeVisible();
      const review = async (version: string, conclusion: string, reason: string) => {
        await page.getByLabel("Evidence reference", { exact: true }).fill(`https://example.test/workflow/${issue.id}`);
        await page.getByLabel("Version", { exact: true }).fill(version);
        await page.getByLabel("Source", { exact: true }).fill("workflow-acceptance");
        const submitted = page.waitForResponse((r) => r.url().endsWith(`/issues/${issue.id}/evidence`) && r.request().method() === "POST");
        await page.getByRole("button", { name: "Submit evidence", exact: true }).click();
        const response = await submitted;
        expect(response.status()).toBe(201);
        const evidence = await response.json() as { id: string };
        const card = page.locator(`#evidence-${evidence.id}`);
        await card.getByRole("combobox", { name: "Conclusion", exact: true }).selectOption(conclusion);
        await card.getByRole("textbox", { name: "Reason", exact: true }).fill(reason);
        const decided = page.waitForResponse((r) => r.url().endsWith(`/issues/${issue.id}/review-decisions`) && r.request().method() === "POST");
        await card.getByRole("button", { name: "Submit decision", exact: true }).click();
        expect((await decided).status()).toBe(201);
        await expect(card.getByText(reason, { exact: true })).toBeVisible();
        expect((await currentIssue()).status).toBe("in_review");
        await verifyNoRuns();
        return evidence.id;
      };
      const oldEvidence = await review("workflow-v1", "evidence_insufficient", "Additional verification is required");
      await move("in_progress");
      await move("in_review");
      await page.reload();
      await page.getByText("Evidence and review", { exact: true }).click();
      const newEvidence = await review("workflow-v2", "confirmed", "Supplemented report was verified by a human");
      for (const stage of customKeys) await move(stage);
      await move("done");
      const decisions = await page.request.get(`${base}/api/issues/${issue.id}/review-decisions`, { headers });
      expect(decisions.ok()).toBeTruthy();
      expect((await decisions.json()).decisions).toEqual(expect.arrayContaining([
        expect.objectContaining({ evidence_id: oldEvidence, conclusion: "evidence_insufficient" }),
        expect.objectContaining({ evidence_id: newEvidence, conclusion: "confirmed" }),
      ]));
      await verifyNoRuns();
    } finally {
      const cleanupErrors: unknown[] = [];
      const attempt = async (action: () => Promise<unknown>) => {
        try { await action(); } catch (error) { cleanupErrors.push(error); }
      };
      await attempt(() => page.close());
      if (workspaceId) {
        await attempt(async () => {
          await api.cleanupReviewWorkspace();
          expect((await api.getWorkspaces()).some((entry) => entry.id === workspaceId)).toBeFalsy();
        });
      }
      if (userId) {
        const createdUserId = userId;
        await attempt(() => api.deleteIsolatedReviewAccount(createdUserId));
      }
      if (cleanupErrors.length) throw new AggregateError(cleanupErrors, "Isolated workflow acceptance cleanup failed");
    }
  });
}
