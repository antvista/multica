import { describe, expect, it, vi, afterEach } from "vitest";
import { fireEvent, screen, waitFor, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderWithI18n } from "../../test/i18n";
import { SkillVersionPanel } from "./skill-version-panel";

const calls = vi.hoisted(() => ({ list: vi.fn(), publish: vi.fn(), rollback: vi.fn() }));
vi.mock("@multica/core/api", () => ({ api: { listSkillVersions: calls.list, publishSkillVersion: calls.publish, setPublishedSkillVersion: calls.rollback } }));
const version = { id: "v1", skill_id: "s1", version: 1, name: "Rules", description: "", content: "Frozen rules", files: [{ path: "notes.txt", content: "Frozen notes" }], content_hash: "sha256:1", published_by: "u1", published_at: "2026-11-27T00:00:00Z", source: null };
function mount(canEdit = true, dirty = false) {
 calls.list.mockResolvedValue({ versions: [version], published_version_id: "v1", versioning_enabled: true });
 return renderWithI18n(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}><SkillVersionPanel wsId="w1" skillId="s1" draftUpdatedAt="2026-11-27T00:00:00Z" canEdit={canEdit} hasUnsavedChanges={dirty} /></QueryClientProvider>);
}
afterEach(() => { cleanup(); vi.clearAllMocks(); });
describe("SkillVersionPanel", () => {
 it("shows immutable content and protects unpublished local changes", async () => {
  mount(true, true); await screen.findByText("Current release");
  expect(screen.getByRole("button", { name: "Publish version" })).toBeDisabled();
  fireEvent.click(screen.getByText("Content snapshot"));
  expect(screen.getByText("Frozen rules")).toBeVisible();
  fireEvent.click(screen.getByText("notes.txt"));
  expect(screen.getByText("Frozen notes")).toBeVisible();
 });
 it("keeps request identity when a publication response is lost", async () => {
  calls.publish.mockRejectedValueOnce(new Error("Lost response")).mockResolvedValueOnce(version); mount(); await screen.findByText("Current release");
  fireEvent.click(screen.getByRole("button", { name: "Publish version" }));
  fireEvent.click(screen.getByRole("button", { name: "Publish version" }));
  await screen.findByText("Lost response");
  fireEvent.click(screen.getByRole("button", { name: "Publish version" }));
  await waitFor(() => expect(calls.publish).toHaveBeenCalledTimes(2));
  expect(calls.publish.mock.calls[0]?.[1]).toEqual(calls.publish.mock.calls[1]?.[1]);
 });
 it("does not offer publication or rollback to a read-only viewer", async () => {
  mount(false); await screen.findByText("Current release"); expect(screen.queryByRole("button", { name: "Publish version" })).toBeNull(); expect(screen.queryByRole("button", { name: "Use this version" })).toBeNull();
 });
});
