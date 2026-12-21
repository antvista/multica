// @vitest-environment node
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { PAGE_GUTTER, PAGE_RAIL } from "./page-header";

const source = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

it("keeps entity page bands full width with a separate shared gutter", () => {
  expect(PAGE_RAIL).toBe("w-full");
  expect(PAGE_GUTTER).toBe("px-4");
});

it.each([
  ["issues/components/issue-detail.tsx", /max-w-4xl px-3|md:px-8|isPeek \? "px-6/],
  ["autopilots/components/autopilot-detail-page.tsx", /max-w-4xl mx-auto p-6|bg-amber-500\/10 px-6/],
  ["squads/components/squad-detail-page.tsx", /overflow-y-auto p-3 md:grid|md:overflow-hidden md:p-6/],
  ["agents/components/agent-overview-pane.tsx", /w-full p-4 sm:p-6 md:p-8|effectiveView === "general" \? "max-w-5xl"/],
  ["skills/components/skill-detail-page.tsx", /<div className="w-full max-w-3xl">/],
  ["members/member-detail-page.tsx", /gap-3 border-b px-6 py-4/],
  ["agents/create/manual-create-agent-page.tsx", /mx-auto w-full max-w-4xl px-5 py-8 sm:px-8/],
  ["agents/create/choose-runtime-page.tsx", /mx-auto w-full max-w-3xl px-5 py-8 sm:px-8/],
])("does not give %s its own outer horizontal padding or centered cap", (file, legacy) => {
  expect((legacy as RegExp).test(source(file as string))).toBe(false);
});

it("does not stack list and actor-panel padding onto the issue row gutter", () => {
  expect(source("issues/components/list-view.tsx")).not.toContain('overflow-y-auto p-2 pt-0');
  expect(source("common/actor-issues-panel.tsx")).not.toContain('contentClassName="p-1"');
  expect(source("issues/components/table-view.tsx")).not.toContain('items-center gap-2 border-b px-3 py-1.5');
});

it("preserves inner markdown and chat reading columns", () => {
  expect(source("chat/components/chat-column.ts")).toContain("max-w-4xl");
  expect(source("skills/components/file-viewer.tsx")).toContain("max-w-[68ch]");
});
