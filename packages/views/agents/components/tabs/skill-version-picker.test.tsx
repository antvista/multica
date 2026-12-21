import { expect, it, vi, afterEach } from "vitest";
import { fireEvent, screen, waitFor, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderWithI18n } from "../../../test/i18n";
import { SkillVersionPicker } from "./skill-version-picker";
const mock = vi.hoisted(() => ({ list: vi.fn(), assigned: vi.fn(), pin: vi.fn() }));
vi.mock("@multica/core/api", () => ({ api: { listSkillVersions: mock.list, listAgentSkills: mock.assigned, setAgentSkillVersion: mock.pin } }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });
it("pins and follows a published version only after an acknowledged response", async () => {
 let pinned: string | null = null;
 mock.list.mockResolvedValue({ versioning_enabled: true, published_version_id: "v1", versions: [{ id: "v1", version: 1 }, { id: "v2", version: 2 }] });
 mock.assigned.mockImplementation(async () => [{ id: "s1", pinned_version_id: pinned }]);
 mock.pin.mockImplementation(async (_a, _s, version) => { pinned = version; });
 renderWithI18n(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><SkillVersionPicker wsId="w1" agentId="a1" skillId="s1" skillName="Rules" canEdit /></QueryClientProvider>);
 const picker = await screen.findByRole("combobox", { name: "Version for Rules" });
 fireEvent.change(picker, { target: { value: "v2" } });
 await waitFor(() => expect(picker).toHaveValue("v2")); expect(mock.pin).toHaveBeenCalledWith("a1", "s1", "v2");
 fireEvent.change(picker, { target: { value: "" } }); await waitFor(() => expect(mock.pin).toHaveBeenCalledWith("a1", "s1", null));
});
