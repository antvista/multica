// @vitest-environment node
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("delays the whole placeholder without delaying real content or removing slow-load feedback",()=>{
 const css=readFileSync(new URL("./base.css",import.meta.url),"utf8");
 expect(css).toMatch(/\.loading-placeholder\s*\{[^}]*animation:\s*skeleton-hold 200ms step-end backwards/);
 expect(css).not.toMatch(/\.loading-placeholder\s*\{[^}]*(?:display:\s*none|visibility:\s*hidden)/);
});
it("does not draw fake issue rows when a new scoped query is cold",()=>{
 const source=readFileSync(new URL("../../views/issues/surface/issue-surface.tsx",import.meta.url),"utf8");
 expect(source).toContain("<PageLoadingStatus />");expect(source).not.toContain("<IssueSurfaceSkeleton");
});
it("uses a quiet route fallback instead of replacing content with fake rows",()=>{
 const source=readFileSync(new URL("../../../apps/web/app/[workspaceSlug]/(dashboard)/loading.tsx",import.meta.url),"utf8");
 expect(source).toContain("PageLoadingStatus");expect(source).not.toContain("Skeleton");
});
