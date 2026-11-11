import { expect, test } from "@playwright/test";
import { buildSurfaceFrameDocument } from "../packages/views/plugins/surface-document";

/**
 * Real Chromium coverage for the host-authored frame around untrusted plugin
 * content. The frame must remain executable with an opaque nested iframe.
 */
test.describe("plugin surface frame document", () => {
  test("loads the trusted wrapper with an opaque nested plugin frame", async ({ page }) => {
    const document = buildSurfaceFrameDocument({
      url: "https://plugin-content.example.test/plugin-surfaces/opaque-token",
      bridgeToken: "one-use-proof",
    });

    await page.setContent("<!doctype html><body></body>");
    await page.evaluate((srcdoc) => {
      const frame = document.createElement("iframe");
      frame.id = "surface";
      frame.sandbox.add("allow-scripts");
      frame.srcdoc = srcdoc;
      document.body.appendChild(frame);
    }, document);

    const surface = page.frameLocator("#surface");
    const pluginFrame = surface.locator("iframe");
    await expect(pluginFrame).toHaveAttribute("sandbox", "allow-scripts");
  });
});
