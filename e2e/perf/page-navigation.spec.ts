import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 1280, height: 800 }, locale: "en-US", serviceWorkers: "block" });

const routes = ["/", "/login", "/usecases", "/download", "/changelog"];

test("common public pages stay within the navigation budget", async ({ browser, baseURL }, testInfo) => {
  const samples: Array<{ path: string; ttfbMs: number; domReadyMs: number }> = [];
  for (const path of routes) {
    const context = await browser.newContext({ baseURL, locale: "en-US", serviceWorkers: "block" });
    try {
      const page = await context.newPage();
      const response = await page.goto(path, { waitUntil: "domcontentloaded" });
      expect(response?.status(), path).toBe(200);
      const timing = await page.evaluate(() => {
        const entry = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming;
        return { ttfbMs: Math.round(entry.responseStart), domReadyMs: Math.round(entry.domContentLoadedEventEnd) };
      });
      samples.push({ path, ...timing });
    } finally {
      await context.close();
    }
  }
  await testInfo.attach("public-page-navigation", { body: JSON.stringify(samples, null, 2), contentType: "application/json" });
  for (const sample of samples) {
    expect(sample.ttfbMs, `${sample.path} TTFB`).toBeLessThan(5000);
    expect(sample.domReadyMs, `${sample.path} DOM ready`).toBeLessThan(5000);
  }
});

test("login navigation reaches an interactive form and records repeated timings", async ({ page }, testInfo) => {
  const samples: number[] = [];
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  for (let index = 0; index < 5; index++) {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    const start = performance.now();
    await page.getByRole("link", { name: "Get started", exact: true }).first().click();
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole("textbox").first()).toBeEditable();
    samples.push(Math.round(performance.now() - start));
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const p90Ms = sorted[Math.ceil(sorted.length * 0.9) - 1]!;
  await testInfo.attach("login-click-to-interactive", { body: JSON.stringify({ samplesMs: samples, p90Ms }, null, 2), contentType: "application/json" });
  expect(errors).toEqual([]);
  expect(p90Ms).toBeLessThan(5000);
});
