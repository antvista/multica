"use client";

import {
  useEffect,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import {
  EMPTY_AGENT_DRAFT,
  applyDraftRuntimeChange,
  fromStoredAgentDraft,
  manualDraftOwner,
  setManualDraftEntry,
  toStoredAgentDraft,
  useManualAgentDraftStore,
  type AgentDraft,
} from "@multica/core/agents";

/**
 * Keeps the manual creation form across navigation (#6287).
 *
 * The reported bug is a tab switch: the desktop shell mounts only the active
 * tab, so coming back is a remount and everything typed was gone. A route
 * change and a reload lose it the same way, so the fix has to be persistence,
 * not a guard on one exit.
 *
 * Two orderings matter here, and both were bugs before they were rules:
 *
 *   - Restore runs before save is armed. A write fired while the form still
 *     held its empty initial state would overwrite the stored draft with
 *     nothing — turning "come back to my form" into "lose my form".
 *   - Writes are scoped to this flow's own slot. Opening a blank form must not
 *     erase a half-finished copy of some agent, and vice versa; the store keys
 *     drafts by owner precisely so one flow cannot answer for another.
 */
export function useManualDraftSync(options: {
  duplicateId: string | null;
  draft: AgentDraft;
  setDraft: Dispatch<SetStateAction<AgentDraft>>;
  /** False until a duplicate has finished seeding; saving before then would
   *  persist the empty form the seed is about to replace. */
  ready: boolean;
  /** The runtime chosen in step 1. It outranks the stored draft's, whose
   *  per-runtime fields are dropped when the two differ. */
  runtimeId?: string | null;
  mode?: "bound" | "draft";
}): void {
  const { duplicateId, draft, setDraft, ready, runtimeId, mode = "bound" } = options;
  const owner = manualDraftOwner(duplicateId, mode);

  const setStored = useManualAgentDraftStore((state) => state.setDraft);
  const [restoredOwner, setRestoredOwner] = useState<string | null>(null);

  useEffect(() => {
    if (restoredOwner === owner || !ready) return;
    // Read at apply time rather than subscribing: this runs once, and a
    // subscription would re-fire it on every keystroke's own write.
    const persisted = useManualAgentDraftStore.getState().draft.byOwner[owner];
    if (persisted) {
      const stored = fromStoredAgentDraft(persisted.draft, persisted.runtimeId);
      setDraft(mode === "draft"
        ? safeUnboundDraft(stored)
        : runtimeId && runtimeId !== stored.runtimeId
          ? applyDraftRuntimeChange(stored, runtimeId)
          : stored);
    } else if (restoredOwner !== null && !duplicateId) {
      setDraft(mode === "draft" ? EMPTY_AGENT_DRAFT : { ...EMPTY_AGENT_DRAFT, runtimeId: runtimeId ?? "" });
    }
    setRestoredOwner(owner);
  }, [duplicateId, mode, owner, ready, restoredOwner, runtimeId, setDraft]);

  useEffect(() => {
    if (restoredOwner !== owner || !ready) return;
    const current = useManualAgentDraftStore.getState().draft;
    const storedDraft = mode === "draft" ? safeUnboundDraft(draft) : draft;
    setStored(
      setManualDraftEntry(current, owner, {
        runtimeId: storedDraft.runtimeId,
        draft: toStoredAgentDraft(storedDraft, null),
      }),
    );
  }, [draft, mode, owner, ready, restoredOwner, setStored]);
}

function safeUnboundDraft(draft: AgentDraft): AgentDraft {
  return { ...EMPTY_AGENT_DRAFT, name: draft.name, description: draft.description,
    instructions: draft.instructions, avatarUrl: draft.avatarUrl, gitlabMergePermissions: draft.gitlabMergePermissions };
}

/** Drops this flow's slot once its agent exists, leaving other flows alone. */
export function clearManualDraftForOwner(duplicateId: string | null, mode: "bound" | "draft" = "bound"): void {
  const store = useManualAgentDraftStore.getState();
  store.setDraft(
    setManualDraftEntry(store.draft, manualDraftOwner(duplicateId, mode), null),
  );
}
