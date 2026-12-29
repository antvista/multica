// @vitest-environment jsdom

import type { ReactNode } from "react";
import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EMPTY_AGENT_DRAFT, toStoredAgentDraft, useManualAgentDraftStore } from "@multica/core/agents";
import { ApiError } from "@multica/core/api";
import { I18nProvider } from "@multica/core/i18n/react";
import type { Agent } from "@multica/core/types";
import { workspaceKeys } from "@multica/core/workspace/queries";
import enAgents from "../../locales/en/agents.json";

const mockCreateAgent = vi.hoisted(() => vi.fn());
const mockReplace = vi.hoisted(() => vi.fn());
const mockAddSquadMember = vi.hoisted(() => vi.fn());
const mockScope = vi.hoisted(() => ({ slug: "acme", workspaceId: "ws-1", userId: "user-1" }));
vi.mock("@multica/core/platform", () => ({
  getCurrentSlug: () => mockScope.slug,
  getCurrentWsId: () => mockScope.workspaceId,
}));
vi.mock("@multica/core/auth", () => ({ useAuthStore: { getState: () => ({ user: { id: mockScope.userId } }) } }));

vi.mock("@multica/core/hooks", () => ({
  useWorkspaceId: () => "ws-1",
}));

vi.mock("@multica/core/paths", () => ({
  useWorkspacePaths: () => ({
    agentDetail: (agentId: string) => `/acme/agents/${agentId}`,
    squadDetail: (squadId: string) => `/acme/squads/${squadId}`,
    newAgentDone: (agentId: string) => `/acme/agents/new/done/${agentId}`,
  }),
}));

vi.mock("../../navigation", () => ({
  useNavigation: () => ({ replace: mockReplace }),
}));

vi.mock("@multica/core/api", () => {
  class ApiError extends Error {
    status: number;
    constructor(message: string, status: number) {
      super(message);
      this.status = status;
    }
  }
  return {
    api: {
      createAgent: mockCreateAgent,
      addSquadMember: mockAddSquadMember,
    },
    ApiError,
  };
});

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), warning: vi.fn() },
}));

import { useCreateAgentSubmit } from "./use-create-agent-submit";

const CREATED_AGENT: Agent = {
  id: "agent-new",
  workspace_id: "ws-1",
  runtime_id: "runtime-1",
  name: "Blank agent",
  description: "",
  instructions: "",
  avatar_url: null,
  runtime_mode: "local",
  runtime_config: {},
  custom_args: [],
  visibility: "workspace",
  permission_mode: "public_to",
  invocation_targets: [{ target_type: "workspace", target_id: null }],
  status: "idle",
  max_concurrent_tasks: 1,
  model: "",
  owner_id: "user-1",
  skills: [],
  created_at: "2026-08-15T00:00:00Z",
  updated_at: "2026-08-15T00:00:00Z",
  archived_at: null,
  archived_by: null,
};

function wrapper(queryClient: QueryClient) {
  return function TestWrapper({ children }: { children: ReactNode }) {
    return (
      <I18nProvider locale="en" resources={{ en: { agents: enAgents } }}>
        <QueryClientProvider client={queryClient}>
          {children}
        </QueryClientProvider>
      </I18nProvider>
    );
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(mockScope, { slug: "acme", workspaceId: "ws-1", userId: "user-1" });
  mockReplace.mockReset();
  useManualAgentDraftStore.getState().clearDraft();
  mockCreateAgent.mockResolvedValue(CREATED_AGENT);
});

describe("useCreateAgentSubmit cache handoff", () => {
  it.each(["bound", "draft"] as const)("submits explicitly configured scopes in %s creation", async (mode) => {
    const permission = { connection_id: "connection-1", project_path: "group/project", target_branches: ["main"], allow_squash: false, allow_remove_source_branch: false };
    const qc = new QueryClient();
    const { result } = renderHook(() => useCreateAgentSubmit({ mode, draft: { ...EMPTY_AGENT_DRAFT, name: "Engineer", gitlabMergePermissions: [permission] }, runtimeId: mode === "draft" ? null : "runtime-1", squadId: null }), { wrapper: wrapper(qc) });
    await act(async () => { await result.current.create(); });
    expect(mockCreateAgent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ gitlab_merge_permissions: [permission] }));
  });
  it.each(["bound", "draft"] as const)("does not allow another POST after %s creation commits but its callback fails", async (mode) => {
    const qc = new QueryClient();
    const agent = mode === "draft" ? { ...CREATED_AGENT, runtime_id: "", runtime_bound: false, status: "offline" as const } : CREATED_AGENT;
    mockCreateAgent.mockResolvedValue(agent);
    const onCreated = vi.fn().mockRejectedValue(new Error("post-create cleanup failed"));
    const { result } = renderHook(() => useCreateAgentSubmit({ mode, draft: { ...EMPTY_AGENT_DRAFT, name: "Engineer" },
      runtimeId: mode === "draft" ? null : "runtime-1", squadId: null, onCreated }), { wrapper: wrapper(qc) });
    await act(async () => { await result.current.create(); });
    await act(async () => { await result.current.create(); });
    expect(mockCreateAgent).toHaveBeenCalledTimes(1);
    expect(mockReplace).toHaveBeenCalledExactlyOnceWith(mode === "draft" ? "/acme/agents/agent-new" : "/acme/agents/new/done/agent-new");
    expect(qc.getQueryData(workspaceKeys.agent("ws-1", "agent-new"))).toEqual(agent);
  });

  it.each(["workspace", "user", "unmount"] as const)("does not clear or navigate a new scope after delayed success and %s change", async (change) => {
    const qc = new QueryClient();
    let resolve!: (agent: Agent) => void;
    mockCreateAgent.mockReturnValue(new Promise<Agent>(done => { resolve = done; }));
    const onCreated = vi.fn();
    const { result, unmount } = renderHook(() => useCreateAgentSubmit({ mode: "draft", draft: { ...EMPTY_AGENT_DRAFT, name: "Engineer" }, runtimeId: null, squadId: null, onCreated }), { wrapper: wrapper(qc) });
    let sending!: Promise<void>;
    act(() => { sending = result.current.create(); });
    if (change === "workspace") Object.assign(mockScope, { slug: "other", workspaceId: "ws-2" });
    if (change === "user") mockScope.userId = "user-2";
    if (change === "unmount") unmount();
    const newer = { runtimeId: "", draft: toStoredAgentDraft({ ...EMPTY_AGENT_DRAFT, name: "Other scope work" }, null) };
    act(() => useManualAgentDraftStore.getState().setDraft({ byOwner: { unbound: newer } }));
    await act(async () => { resolve({ ...CREATED_AGENT, runtime_id: "", status: "offline" }); await sending; });
    expect(mockCreateAgent).toHaveBeenCalledTimes(1);
    expect(useManualAgentDraftStore.getState().draft.byOwner).toEqual({ unbound: newer });
    expect(mockReplace).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
  });

  it("saves an unbound draft once, clears only its slot and opens hydrated detail", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const agent = { ...CREATED_AGENT, runtime_id: "", runtime_bound: false, status: "offline" as const,
      permission_mode: "private" as const, visibility: "private" as const, invocation_targets: [] };
    mockCreateAgent.mockResolvedValue(agent);
    const entry = { runtimeId: "", draft: toStoredAgentDraft({ ...EMPTY_AGENT_DRAFT, name: "Engineer" }, null) };
    useManualAgentDraftStore.getState().setDraft({ byOwner: { blank: entry, unbound: entry } });
    vi.spyOn(qc, "invalidateQueries").mockReturnValue(new Promise<void>(() => {}));
    const onCreated = vi.fn(() => {
      expect(qc.getQueryData(workspaceKeys.agent("ws-1", agent.id))).toEqual(agent);
    });
    mockReplace.mockImplementation(() => {
      expect(qc.getQueryData(workspaceKeys.agent("ws-1", agent.id))).toEqual(agent);
      expect(useManualAgentDraftStore.getState().draft.byOwner).toEqual({ blank: entry });
    });
    const { result } = renderHook(() => useCreateAgentSubmit({ mode: "draft",
      draft: { ...EMPTY_AGENT_DRAFT, name: "Engineer", runtimeId: "runtime-1", model: "codex", skillIds: new Set(["skill-1"]) },
      runtimeId: null, squadId: "squad-1", template: "template", duplicateSource: CREATED_AGENT, onCreated,
    }), { wrapper: wrapper(qc) });
    await act(async () => { await Promise.all([result.current.create(), result.current.create()]); });
    expect(mockCreateAgent).toHaveBeenCalledExactlyOnceWith({ name: "Engineer", description: "", instructions: "", save_as_draft: true, permission_mode: "private" });
    expect(mockAddSquadMember).not.toHaveBeenCalled();
    expect(mockReplace).toHaveBeenCalledExactlyOnceWith("/acme/agents/agent-new");
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  it("keeps input and local draft after an older server refuses the request", async () => {
    const qc = new QueryClient();
    mockCreateAgent.mockRejectedValue(new ApiError("runtime_id is required", 400, "Bad Request"));
    const draft = { ...EMPTY_AGENT_DRAFT, name: "Engineer" };
    const entry = { runtimeId: "", draft: toStoredAgentDraft(draft, null) };
    useManualAgentDraftStore.getState().setDraft({ byOwner: { unbound: entry } });
    const onCreated = vi.fn();
    const { result } = renderHook(() => useCreateAgentSubmit({ mode: "draft", draft, runtimeId: null, squadId: null, onCreated }), { wrapper: wrapper(qc) });
    await act(async () => { await result.current.create(); });
    expect(result.current.formError).toBe("runtime_id is required");
    expect(result.current.creating).toBe(false);
    expect(draft.name).toBe("Engineer");
    expect(useManualAgentDraftStore.getState().draft.byOwner).toEqual({ unbound: entry });
    expect(qc.getQueryData(workspaceKeys.agent("ws-1", "agent-new"))).toBeUndefined();
    expect(mockCreateAgent).toHaveBeenCalledTimes(1);
    expect(mockReplace).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
    expect(mockAddSquadMember).not.toHaveBeenCalled();
  });

  it("hydrates list and detail before navigating without awaiting reconciliation", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    queryClient.setQueryData<Agent[]>(workspaceKeys.agents("ws-1"), []);

    // A slow list reconciliation must not gate the detail route.
    vi.spyOn(queryClient, "invalidateQueries").mockReturnValue(
      new Promise<void>(() => {}),
    );
    let navigationSnapshot:
      | { path: string; list: Agent[] | undefined; detail: Agent | undefined }
      | undefined;
    mockReplace.mockImplementation((path: string) => {
      navigationSnapshot = {
        path,
        list: queryClient.getQueryData<Agent[]>(
          workspaceKeys.agents("ws-1"),
        ),
        detail: queryClient.getQueryData<Agent>(
          workspaceKeys.agent("ws-1", CREATED_AGENT.id),
        ),
      };
    });

    const { result } = renderHook(
      () =>
        useCreateAgentSubmit({
          draft: {
            ...EMPTY_AGENT_DRAFT,
            name: CREATED_AGENT.name,
            runtimeId: CREATED_AGENT.runtime_id,
          },
          runtimeId: CREATED_AGENT.runtime_id,
          squadId: null,
        }),
      { wrapper: wrapper(queryClient) },
    );

    await act(async () => {
      await result.current.create();
    });

    expect(navigationSnapshot).toEqual({
      path: "/acme/agents/new/done/agent-new",
      list: [CREATED_AGENT],
      detail: CREATED_AGENT,
    });
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
      queryKey: workspaceKeys.agents("ws-1"),
    });
  });
});
