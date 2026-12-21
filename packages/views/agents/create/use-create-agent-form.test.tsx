import type { ReactNode } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AGENT_DESCRIPTION_MAX_LENGTH } from "@multica/core/agents";
import { useCreateAgentForm } from "./use-create-agent-form";

const catalogs = vi.hoisted(() => ({ runtimes: vi.fn(), members: vi.fn(), skills: vi.fn() }));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));
vi.mock("@multica/core/auth", () => ({ useAuthStore: () => ({ id: "user-1" }) }));
vi.mock("@multica/core/runtimes", () => ({
  isRuntimeUsableForUser: () => true,
  runtimeListOptions: () => ({ queryKey: ["runtimes"], queryFn: catalogs.runtimes }),
}));
vi.mock("@multica/core/workspace/queries", () => ({
  memberListOptions: () => ({ queryKey: ["members"], queryFn: catalogs.members }),
  skillListOptions: () => ({ queryKey: ["skills"], queryFn: catalogs.skills }),
}));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

function mount(mode: "draft" | "bound") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(["runtimes"], [{ id: "online-runtime", status: "online", provider: "codex" }]);
  qc.setQueryData(["members"], [{ user_id: "another-user" }]);
  qc.setQueryData(["skills"], [{ id: "skill-1" }]);
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  return renderHook(() => useCreateAgentForm({ mode, runtimeSeed: { ready: true, runtimeId: "online-runtime" } }), { wrapper });
}

describe("unbound creation form", () => {
  it("does not select or query runtime and grant catalogs even when cached online", () => {
    const { result } = mount("draft");
    expect(result.current.draft.runtimeId).toBe("");
    expect(result.current.selectedRuntime).toBeNull();
    expect(result.current.runtimes).toEqual([]);
    expect(result.current.members).toEqual([]);
    expect(result.current.workspaceSkills).toEqual([]);
    expect(result.current.draftReady).toBe(true);
    expect(catalogs.runtimes).not.toHaveBeenCalled();
    expect(catalogs.members).not.toHaveBeenCalled();
    expect(catalogs.skills).not.toHaveBeenCalled();
  });

  it("rejects overlong descriptions without requiring a runtime", () => {
    const { result } = mount("draft");
    act(() => result.current.setDraft(d => ({ ...d, description: "x".repeat(AGENT_DESCRIPTION_MAX_LENGTH + 1) })));
    expect(result.current.draftReady).toBe(false);
    act(() => result.current.setDraft(d => ({ ...d, description: "Safe" })));
    expect(result.current.draftReady).toBe(true);
  });

  it("retains explicit runtime seeding for ordinary creation", async () => {
    catalogs.runtimes.mockResolvedValue([{ id: "online-runtime", status: "online", provider: "codex" }]);
    catalogs.members.mockResolvedValue([]);
    catalogs.skills.mockResolvedValue([]);
    const { result } = mount("bound");
    await waitFor(() => expect(result.current.draft.runtimeId).toBe("online-runtime"));
    expect(result.current.draftReady).toBe(true);
  });
});
