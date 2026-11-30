// @vitest-environment node
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("limits every material rule to an explicit product surface", () => {
  const css = readFileSync(new URL("./materials.css", import.meta.url), "utf8");
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]+)\}/g)];
  expect(rules.length).toBeGreaterThan(5);
  for (const [, selectors, declarations] of rules) {
    for (const selector of selectors!.trim().split(",")) expect(selector.trim()).toMatch(/^\[data-product-material\]/);
    expect(declarations).not.toMatch(/(?:^|;)\s*(?:height|width|min-height|max-height|padding|margin|overflow|position|transform|filter|backdrop-filter|contain|font-size)\s*:/);
  }
});

it("preserves card focus feedback alongside hover and selection", () => {
  const css = readFileSync(new URL("./materials.css", import.meta.url), "utf8");
  expect(css).toContain('[data-material-part="card"]:focus-within');
  expect(css).toContain('[data-material-part="card"]:hover:focus-within');
  expect(css).toMatch(/:focus-within\s*\{\s*border-color:\s*var\(--brand\)/);
});

it("keeps sticky headers opaque and selected rows distinct from hover", () => {
  const css = readFileSync(new URL("./materials.css", import.meta.url), "utf8");
  expect(css).toContain('[data-material-part="list-header"]');
  expect(css).toContain("background-color: var(--table-header)");
  expect(css).toContain('[data-material-selected="true"]');
  expect(css).toContain("background-color: var(--surface-selected)");
  expect(css).toContain("inset 2px 0 0 var(--brand)");
  expect(css).toContain('[data-material-part="table"]');
  expect(css).toContain("--background: var(--surface)");
  expect(css).toContain('[data-material-part="table-row"] > td');
});
