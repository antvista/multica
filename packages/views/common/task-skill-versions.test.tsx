import { expect, it, vi, afterEach } from "vitest";
import { fireEvent, screen, waitFor, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderWithI18n } from "../test/i18n";
import { TaskSkillVersionsButton } from "./task-skill-versions";
const read = vi.hoisted(() => vi.fn());
vi.mock("@multica/core/api", () => ({ api: { getTaskSkillVersions: read } }));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "w1" }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });
it("loads actual prepared versions only when the execution record is opened", async () => {
 read.mockResolvedValue({ supported: true, skills: [{ id: "deleted", name: "Frozen rules", version: 1, content_hash: "hash", status: "prepared" }], preparations: [{ attempt: 1, prepared_at: "2026-11-27T00:00:00Z" }] });
 renderWithI18n(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TaskSkillVersionsButton taskId="task1" /></QueryClientProvider>);
 expect(read).not.toHaveBeenCalled(); fireEvent.click(screen.getByRole("button", { name: "Skill versions" }));
 await screen.findByText("Frozen rules"); await waitFor(() => expect(read).toHaveBeenCalledTimes(1)); expect(screen.getByText("Prepared by execution host")).toBeVisible();
 expect(screen.getByText(/not that the model invoked/)).toBeVisible();
});
