// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import {
  EMPTY_AGENT_DRAFT,
  toStoredAgentDraft,
  useManualAgentDraftStore,
  type AgentDraft,
} from "@multica/core/agents";
import { clearManualDraftForOwner, useManualDraftSync } from "./use-manual-draft-sync";

function seedStoredDraft(owner: string, name: string) {
  useManualAgentDraftStore.getState().setDraft({
    byOwner: {
      [owner]: {
        runtimeId: "runtime-1",
        draft: toStoredAgentDraft({ ...EMPTY_AGENT_DRAFT, name }, null),
      },
    },
  });
}

function mountSync(duplicateId: string | null, draft: AgentDraft) {
  const setDraft = vi.fn();
  const view = renderHook(() =>
    useManualDraftSync({ duplicateId, draft, setDraft, ready: true }),
  );
  return { setDraft, view };
}

afterEach(() => {
  cleanup();
  useManualAgentDraftStore.getState().clearDraft();
});

describe("useManualDraftSync", () => {
  it("restores and stores only safe draft fields and clears only the unbound slot", () => {
    const unsafe = { ...EMPTY_AGENT_DRAFT, name: "Unbound", description: "Design", instructions: "Read only",
      runtimeId: "runtime-9", model: "codex", skillIds: new Set(["skill-1"]), permissionScope: "workspace" as const,
    };
    const byOwner = { blank: { runtimeId: "runtime-1", draft: toStoredAgentDraft({ ...unsafe, name: "Bound" }, null) },
      unbound: { runtimeId: "runtime-9", draft: toStoredAgentDraft(unsafe, null) } };
    useManualAgentDraftStore.getState().setDraft({ byOwner });
    const { result } = renderHook(() => {
      const [draft, setDraft] = useState(EMPTY_AGENT_DRAFT);
      useManualDraftSync({ mode: "draft", duplicateId: null, draft, setDraft, ready: true, runtimeId: "runtime-1" });
      return { draft, setDraft };
    });
    expect(result.current.draft).toEqual({ ...EMPTY_AGENT_DRAFT, name: "Unbound", description: "Design", instructions: "Read only" });
    act(() => result.current.setDraft(d => ({ ...d, name: "Edited", model: "do-not-save" })));
    const stored = useManualAgentDraftStore.getState().draft.byOwner;
    expect(stored.blank).toEqual(byOwner.blank);
    expect(stored.unbound).toMatchObject({ runtimeId: "", draft: { name: "Edited", model: "", skill_ids: [], permission_scope: "private" } });
    act(() => clearManualDraftForOwner(null, "draft"));
    expect(useManualAgentDraftStore.getState().draft.byOwner).toEqual({ blank: byOwner.blank });
  });

  it("preserves explicit scopes when saving and restoring an unbound draft", () => {
    const permission = { connection_id: "connection-1", project_path: "group/project", target_branches: ["main"], allow_squash: false, allow_remove_source_branch: false };
    const initial = { ...EMPTY_AGENT_DRAFT, name: "Engineer", gitlabMergePermissions: [permission] };
    const { result, unmount } = renderHook(() => {
      const [draft, setDraft] = useState<AgentDraft>(initial);
      useManualDraftSync({ mode: "draft", duplicateId: null, draft, setDraft, ready: true });
      return draft;
    });
    expect(result.current.gitlabMergePermissions).toEqual([permission]);
    expect(useManualAgentDraftStore.getState().draft.byOwner.unbound?.draft.gitlab_merge_permissions).toEqual([permission]);
    unmount();
    const restored = renderHook(() => {
      const [draft, setDraft] = useState(EMPTY_AGENT_DRAFT);
      useManualDraftSync({ mode: "draft", duplicateId: null, draft, setDraft, ready: true });
      return draft;
    });
    expect(restored.result.current.gitlabMergePermissions).toEqual([permission]);
  });

  it("restores each mounted mode without copying old state into the new slot", () => {
    const entry = (name: string) => ({ runtimeId: "runtime-1", draft: toStoredAgentDraft({ ...EMPTY_AGENT_DRAFT, name }, null) });
    useManualAgentDraftStore.getState().setDraft({ byOwner: { blank: entry("Bound"), unbound: entry("Draft") } });
    const { result, rerender } = renderHook(({ mode }: { mode: "draft" | "bound" }) => {
      const [draft, setDraft] = useState(EMPTY_AGENT_DRAFT);
      useManualDraftSync({ mode, duplicateId: null, draft, setDraft, ready: true });
      return draft;
    }, { initialProps: { mode: "bound" } });
    expect(result.current.name).toBe("Bound");
    rerender({ mode: "draft" });
    expect(result.current.name).toBe("Draft");
    expect(result.current.runtimeId).toBe("");
    expect(useManualAgentDraftStore.getState().draft.byOwner.blank?.draft.name).toBe("Bound");
    rerender({ mode: "bound" });
    expect(result.current.name).toBe("Bound");
    expect(useManualAgentDraftStore.getState().draft.byOwner.unbound?.draft.name).toBe("Draft");
  });

  it("preserves a newly seeded duplicate after switching from an unbound form", () => {
    const { result, rerender } = renderHook(({ duplicateId, ready }: { duplicateId: string | null; ready: boolean }) => {
      const [draft, setDraft] = useState({ ...EMPTY_AGENT_DRAFT, name: "Unbound" });
      useManualDraftSync({ mode: duplicateId ? "bound" : "draft", duplicateId, draft, setDraft, ready });
      return { draft, setDraft };
    }, { initialProps: { duplicateId: null as string | null, ready: true } });
    rerender({ duplicateId: "agent-A", ready: false });
    act(() => result.current.setDraft({ ...EMPTY_AGENT_DRAFT, name: "Copied A", instructions: "Copied instructions", runtimeId: "runtime-1", model: "model-1" }));
    rerender({ duplicateId: "agent-A", ready: true });
    expect(result.current.draft).toMatchObject({ name: "Copied A", instructions: "Copied instructions", runtimeId: "runtime-1", model: "model-1" });
    expect(useManualAgentDraftStore.getState().draft.byOwner["duplicate:agent-A"]?.draft.name).toBe("Copied A");
    expect(useManualAgentDraftStore.getState().draft.byOwner.unbound?.draft.name).toBe("Unbound");
  });

  it("restores the draft belonging to this flow", () => {
    seedStoredDraft("duplicate:agent-A", "Half-finished copy of A");

    const { setDraft } = mountSync("agent-A", EMPTY_AGENT_DRAFT);

    expect(setDraft).toHaveBeenCalledTimes(1);
    expect(setDraft.mock.calls[0]?.[0]).toMatchObject({
      name: "Half-finished copy of A",
      runtimeId: "runtime-1",
    });
  });

  // The regression: opening a second flow used to write its own blank form over
  // the first one's slot, destroying it before the user typed anything.
  it("does not touch another flow's draft when it opens", () => {
    seedStoredDraft("duplicate:agent-A", "Half-finished copy of A");

    const { setDraft } = mountSync(null, EMPTY_AGENT_DRAFT);

    expect(setDraft).not.toHaveBeenCalled();
    expect(
      useManualAgentDraftStore.getState().draft.byOwner["duplicate:agent-A"]
        ?.draft.name,
    ).toBe("Half-finished copy of A");
  });

  it("does not adopt another flow's draft either", () => {
    seedStoredDraft("duplicate:agent-A", "Half-finished copy of A");

    const { setDraft } = mountSync("agent-B", EMPTY_AGENT_DRAFT);

    expect(setDraft).not.toHaveBeenCalled();
    expect(
      useManualAgentDraftStore.getState().draft.byOwner["duplicate:agent-A"]
        ?.draft.name,
    ).toBe("Half-finished copy of A");
  });

  it("stores this flow's own edits beside the others", () => {
    seedStoredDraft("duplicate:agent-A", "Half-finished copy of A");

    mountSync(null, { ...EMPTY_AGENT_DRAFT, name: "A blank one" });

    const byOwner = useManualAgentDraftStore.getState().draft.byOwner;
    expect(byOwner.blank?.draft.name).toBe("A blank one");
    expect(byOwner["duplicate:agent-A"]?.draft.name).toBe(
      "Half-finished copy of A",
    );
  });
});
