import { test, expect } from "@playwright/test";
import { TestApiClient } from "./fixtures";

test("runtime management keeps scanning and removes the quick-test surface and API", async ({ page }, testInfo) => {
  test.skip(process.env.MULTICA_RUN_REVIEW_ACCEPTANCE !== "1", "Requires isolated deployed test authorization");
  const api = new TestApiClient(), run = crypto.randomUUID(), slug = `e2e-review-${run}`;
  let userId: string | undefined, workspaceId: string | undefined;
  try {
    const auth = await api.loginNewReviewAccount(`e2e-review-${run}@multica.ai`, "Runtime Simplification Acceptance");
    userId = auth.user.id;
    const workspace = await api.createReviewWorkspace("Runtime scanning", slug);
    workspaceId = workspace.id;
    await api.markUserOnboarded();
    const runtimeId = await api.seedRuntime("Isolated scan runtime");
    await page.addInitScript(token => {
      localStorage.setItem("multica_token", token!);
      localStorage.setItem("multica:chat:isOpen", "false");
    }, api.getToken());
    const requests: string[] = [];
    page.on("request", request => {
      if (new URL(request.url()).pathname.endsWith("/test")) requests.push(request.url());
    });
    await page.goto(`/${slug}/runtimes`);
    await page.locator(`a[href*="${runtimeId}"]`).first().click();
    const scanButton = page.getByRole("button", { name: "Scan installed runtimes", exact: true });
    await expect(scanButton).toBeVisible();
    await expect(scanButton).toBeDisabled();
    const scanResponse = await page.request.post(`${process.env.NEXT_PUBLIC_API_URL}/api/runtimes/${runtimeId}/scan`, {
      headers: { Authorization: `Bearer ${api.getToken()}`, "X-Workspace-ID": workspaceId },
    });
    expect(scanResponse.status()).toBe(503);
    expect((await scanResponse.json()).code).toBe("runtime_scan_unavailable");
    await page.getByRole("button", { name: "Row actions", exact: true }).first().click();
    await expect(page.getByRole("menuitem", { name: "Quick test", exact: true })).toHaveCount(0);
    await expect(page.getByRole("menuitem", { name: "Delete", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "Test model response", exact: true })).toHaveCount(0);
    expect(requests).toEqual([]);
    const removed = await page.request.post(`${process.env.NEXT_PUBLIC_API_URL}/api/runtimes/${runtimeId}/test`, {
      headers: { Authorization: `Bearer ${api.getToken()}`, "X-Workspace-ID": workspaceId },
      data: { mode: "diagnostic" },
    });
    expect(removed.status()).toBe(404);
    await page.screenshot({ path: testInfo.outputPath("runtime-scanning-only.png"), fullPage: true, animations: "disabled" });
    await testInfo.attach("runtime-scanning-only", { path: testInfo.outputPath("runtime-scanning-only.png"), contentType: "image/png" });
  } finally {
    await page.close();
    if (workspaceId) await api.cleanupReviewWorkspace();
    if (userId) await api.deleteIsolatedReviewAccount(userId);
  }
});
