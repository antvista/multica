import { test, expect } from "@playwright/test";
import { TestApiClient } from "./fixtures";

const API = process.env.NEXT_PUBLIC_API_URL;

test("published skill versions survive draft changes, pinning and task preparation", async ({ page }, testInfo) => {
  test.skip(process.env.MULTICA_RUN_REVIEW_ACCEPTANCE !== "1", "Requires isolated deployed-data authorization");
  const api = new TestApiClient();
  const run = crypto.randomUUID();
  let userId: string | undefined;
  let workspaceId: string | undefined;
  let taskId: string | undefined;
  let cleanupError: unknown;
  try {
    const auth = await api.loginNewReviewAccount(`e2e-review-${run}@multica.ai`, "Skill Version Acceptance");
    userId = auth.user.id;
    const workspace = await api.createReviewWorkspace("Skill version acceptance", `e2e-review-${run}`);
    workspaceId = workspace.id;
    await api.markUserOnboarded();
    const headers = { Authorization: `Bearer ${api.getToken()}`, "X-Workspace-ID": workspace.id };
    const get = async (path: string) => {
      const response = await page.request.get(`${API}/api/${path}`, { headers });
      expect(response.ok(), `${path} ${response.status()}`).toBe(true);
      return response.json();
    };
    const post = async (path: string, data: unknown) => {
      const response = await page.request.post(`${API}/api/${path}`, { headers, data });
      expect(response.ok(), `${path} ${response.status()}`).toBe(true);
      return response.status() === 204 ? null : response.json();
    };
    const put = async (path: string, data: unknown) => {
      const response = await page.request.put(`${API}/api/${path}`, { headers, data });
      expect(response.ok(), `${path} ${response.status()}`).toBe(true);
      return response.status() === 204 ? null : response.json();
    };
    const skill = await post("skills", {
      name: `Versioned skill ${run}`,
      description: "Isolated version verification",
      content: "# Published one\nKeep the original rules.",
      files: [{ path: "references/rules.txt", content: "Original reference" }],
    });
    const before = await get(`skills/${skill.id}`);
    const request = { request_id: crypto.randomUUID(), expected_updated_at: before.updated_at };
    const v1 = await post(`skills/${skill.id}/versions`, request);
    expect(v1.version).toBe(1);
    expect(v1.content).toBe(before.content);
    expect(v1.files).toEqual(expect.arrayContaining([{ path: "references/rules.txt", content: "Original reference" }]));
    expect((await post(`skills/${skill.id}/versions`, request)).id).toBe(v1.id);
    const conflict = await page.request.post(`${API}/api/skills/${skill.id}/versions`, {
      headers, data: { ...request, expected_updated_at: "2020-01-01T00:00:00Z" },
    });
    expect(conflict.status()).toBe(409);

    const runtimeId = await api.seedRuntime("Unconnected skill-version test runtime");
    const agent = await post("agents", { name: `Skill version agent ${run}`, runtime_id: runtimeId, visibility: "private" });
    await put(`agents/${agent.id}/skills`, { skill_ids: [skill.id] });
    await put(`agents/${agent.id}/skills/${skill.id}/version`, { version_id: v1.id });
    expect((await get(`agents/${agent.id}/skills`))[0].pinned_version_id).toBe(v1.id);
    const chat = await post("chat/sessions", { agent_id: agent.id, title: "Skill snapshot verification without model execution" });
    const queued = await post(`chat/sessions/${chat.id}/messages`, { content: "Version snapshot verification only" });
    taskId = queued.task_id;
    expect(taskId).toBeTruthy();
    const claimResponse = await page.request.post(`${API}/api/daemon/runtimes/${runtimeId}/tasks/claim`, {
      headers: { ...headers, "X-Client-Capabilities": "skill-bundles-v1" }, data: {},
    });
    expect(claimResponse.ok()).toBe(true);
    const claim = (await claimResponse.json()).task;
    expect(claim.id).toBe(taskId);
    expect(claim.skill_selection_frozen).toBe(true);
    const refs = claim.agent.skill_refs;
    const ref = refs.find((item: { id: string }) => item.id === skill.id);
    expect(ref.version_id).toBe(v1.id);
    const selected = await get(`tasks/${taskId}/skill-versions`);
    expect(selected.skills.find((item: { id: string }) => item.id === skill.id).status).not.toBe("prepared");

    await put(`skills/${skill.id}`, { content: "# Draft two\nNew rules are not published.", files: [{ path: "references/rules.txt", content: "Draft reference" }] });
    let versions = await get(`skills/${skill.id}/versions`);
    expect(versions.versions).toHaveLength(1);
    expect(versions.published_version_id).toBe(v1.id);
    const freshDraft = await get(`skills/${skill.id}`);
    const v2 = await post(`skills/${skill.id}/versions`, { request_id: crypto.randomUUID(), expected_updated_at: freshDraft.updated_at });
    expect(v2.version).toBe(2);
    expect(v2.content_hash).not.toBe(v1.content_hash);
    await put(`agents/${agent.id}/skills/${skill.id}/version`, { version_id: v2.id });
    await post(`skills/${skill.id}/published-version`, { version_id: v1.id });
    versions = await get(`skills/${skill.id}/versions`);
    expect(versions.published_version_id).toBe(v1.id);
    expect(versions.versions.find((v: { id: string }) => v.id === v1.id).content).toBe(v1.content);
    expect((await get(`skills/${skill.id}`)).content).toBe(v2.content);

    const resolvePath = `daemon/runtimes/${runtimeId}/tasks/${taskId}/skill-bundles/resolve`;
    const resolved = await post(resolvePath, { skills: refs.map((item: { id: string; source: string; hash: string }) => ({ id: item.id, source: item.source, hash: item.hash })) });
    const frozen = resolved.bundles.find((item: { id: string }) => item.id === skill.id);
    expect(frozen.version_id).toBe(v1.id);
    expect(frozen.content).toBe(v1.content);
    const preparedPath = `daemon/runtimes/${runtimeId}/tasks/${taskId}/skill-bundles/prepared`;
    const prepared = { attempt: claim.attempt, dispatched_at: claim.dispatched_at, skills: refs.map((item: { id: string; source: string; version_id?: string; hash: string }) => ({ id: item.id, source: item.source, version_id: item.version_id, hash: item.hash })) };
    const wrong = await page.request.post(`${API}/api/${preparedPath}`, { headers, data: { ...prepared, dispatched_at: "2020-01-01T00:00:00Z" } });
    expect(wrong.status()).toBe(409);
    await post(preparedPath, prepared);
    await post(preparedPath, prepared);
    const history = await get(`tasks/${taskId}/skill-versions`);
    expect(history.skills.find((item: { id: string }) => item.id === skill.id)).toMatchObject({ version_id: v1.id, status: "prepared", content_hash: ref.hash });
    expect(history.preparations).toHaveLength(1);
    await put(`agents/${agent.id}/skills/${skill.id}/version`, { version_id: null });
    expect((await get(`agents/${agent.id}/skills`))[0].pinned_version_id).toBeNull();
    await post(`tasks/${taskId}/cancel`, {});
    taskId = undefined;

    await page.addInitScript(token => { localStorage.setItem("multica_token", token); localStorage.setItem("multica:chat:isOpen", "false"); }, api.getToken()!);
    await page.goto(`/${workspace.slug}/skills/${skill.id}`, { waitUntil: "domcontentloaded" });
    await expect(page.locator("main h1")).toHaveText(skill.name);
    const panel = page.getByTestId("skill-version-history");
    await expect(panel.getByText("Current release", { exact: true })).toBeVisible();
    await panel.getByTestId("skill-version-publish").click();
    const publishDialog = page.getByRole("alertdialog");
    await expect(publishDialog).toBeVisible();
    await publishDialog.getByRole("button", { name: "Publish version", exact: true }).click();
    await expect(publishDialog).toHaveCount(0);
    await expect(panel.getByText("v3", { exact: true })).toBeVisible();
    const oldRelease = panel.locator("li").filter({ has: page.getByText("v1", { exact: true }) });
    await oldRelease.getByRole("button", { name: "Use this version", exact: true }).click();
    const rollbackDialog = page.getByRole("alertdialog");
    await rollbackDialog.getByRole("button", { name: "Use this version", exact: true }).click();
    await expect(rollbackDialog).toHaveCount(0);
    await expect(oldRelease.getByText("Current release", { exact: true })).toBeVisible();
    expect((await get(`skills/${skill.id}`)).content).toBe(v2.content);
    await page.screenshot({ path: testInfo.outputPath("skill-version-history.png"), fullPage: true, animations: "disabled" });

    await page.goto(`/${workspace.slug}/agents/${agent.id}?view=skills`, { waitUntil: "domcontentloaded" });
    const picker = page.getByTestId(`agent-skill-version-${skill.id}`);
    await expect(picker).toBeVisible();
    await picker.selectOption(v2.id);
    await expect(picker).toHaveValue(v2.id);
    expect((await get(`agents/${agent.id}/skills`))[0].pinned_version_id).toBe(v2.id);
    await picker.selectOption("");
    await expect(picker).toHaveValue("");
    expect((await get(`agents/${agent.id}/skills`))[0].pinned_version_id).toBeNull();

    const issue = await post("issues", { title: `Versioned execution ${run}`, assignee_type: "agent", assignee_id: agent.id, status: "in_progress" });
    const issueTasks = await get(`issues/${issue.id}/task-runs`);
    expect(issueTasks).toHaveLength(1);
    taskId = issueTasks[0].id;
    const issueClaimResponse = await page.request.post(`${API}/api/daemon/runtimes/${runtimeId}/tasks/claim`, { headers: { ...headers, "X-Client-Capabilities": "skill-bundles-v1" }, data: {} });
    expect(issueClaimResponse.ok()).toBe(true);
    const issueClaim = (await issueClaimResponse.json()).task;
    expect(issueClaim.id).toBe(taskId);
    expect(issueClaim.agent.skill_refs.find((entry: { id: string }) => entry.id === skill.id).version_id).toBe(v1.id);
    await post(`daemon/runtimes/${runtimeId}/tasks/${taskId}/skill-bundles/prepared`, { attempt: issueClaim.attempt, dispatched_at: issueClaim.dispatched_at, skills: issueClaim.agent.skill_refs.map((entry: { id: string; source: string; hash: string; version_id?: string }) => ({ id: entry.id, source: entry.source, hash: entry.hash, version_id: entry.version_id })) });
    const issueTaskId = taskId;
    await post(`tasks/${taskId}/cancel`, {});
    taskId = undefined;
    await page.goto(`/${workspace.slug}/issues/${issue.id}`, { waitUntil: "domcontentloaded" });
    const recordButton = page.getByTestId(`task-skill-versions-${issueTaskId}`).first();
    await page.locator('div.group\\/execution-log-row').filter({ has: recordButton }).hover();
    await recordButton.click();
    const record = page.getByRole("dialog", { name: "Skill versions", exact: true });
    await expect(record).toBeVisible();
    const selectedSkill = record.locator("li").filter({ has: page.getByText(skill.name, { exact: true }) });
    await expect(selectedSkill).toBeVisible();
    await expect(selectedSkill.getByText("Prepared by execution host", { exact: true })).toBeVisible();
    await expect(selectedSkill.getByText("v1", { exact: true })).toBeVisible();
    await expect(record.getByText(/not that the model invoked/)).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("task-skill-versions.png"), fullPage: true, animations: "disabled" });
    await testInfo.attach("skill-version-contract", { body: JSON.stringify({ published: [v1.id, v2.id], frozen: v1.id, rollback: v1.id, history, modelRequests: 0 }, null, 2), contentType: "application/json" });
  } finally {
    const failures: unknown[] = [];
    if (taskId && workspaceId) {
      try { await page.request.post(`${API}/api/tasks/${taskId}/cancel`, { headers: { Authorization: `Bearer ${api.getToken()}`, "X-Workspace-ID": workspaceId }, data: {} }); } catch (error) { failures.push(error); }
    }
    try { await page.close(); } catch (error) { failures.push(error); }
    if (workspaceId) try { await api.cleanupReviewWorkspace(); } catch (error) { failures.push(error); }
    if (userId) try { await api.deleteIsolatedReviewAccount(userId); } catch (error) { failures.push(error); }
    if (failures.length) cleanupError = new AggregateError(failures, "Skill version acceptance cleanup failed");
    if (cleanupError) throw cleanupError;
  }
});
