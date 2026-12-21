import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { z } from "zod";
import { api } from "../api";
import { defaultStorage } from "../platform/storage";
import type { StorageAdapter } from "../types/storage";
import { TeamSuggestionSchema, type TeamSuggestion } from "./team-suggestion";
import { SquadConstructionScopeSchema, type SquadConstructionConfirmation, type SquadConstructionReceipt } from "./construction";

const PendingSchema = z.object({
  client_request_id: z.string().min(1),
  scope: SquadConstructionScopeSchema.omit({ name: true }),
  // Validate without applying schema trims: same-ID retries must retain the original payload.
  suggestion: z.custom<TeamSuggestion>((value) => TeamSuggestionSchema.safeParse(value).success),
  description: z.string().refine((value) => [...value].length <= 255).optional(),
}).strict();
const PendingListSchema = z.array(PendingSchema);

export function constructionPendingKey(workspaceId: string, userId: string) {
  return `squad-construction-pending:${encodeURIComponent(workspaceId)}:${encodeURIComponent(userId)}`;
}

/** Keeps only user-confirmed requests, never credentials or automatic resubmissions. */
export function useConstructionConfirmation({ workspaceId, userId, active, scopeKey, onBuilt, storage = defaultStorage }: {
  workspaceId: string;
  userId: string | null;
  active: boolean;
  scopeKey: string;
  onBuilt: (receipt: SquadConstructionReceipt) => void;
  storage?: StorageAdapter;
}) {
  const key = constructionPendingKey(workspaceId, userId ?? "");
  const [requests, setRequests] = useState<SquadConstructionConfirmation[]>([]);
  const requestsRef = useRef(requests);
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState<"idle" | "failed" | "cancelled">("idle");
  const [storageFailed, setStorageFailed] = useState(false);
  const storageDirty = useRef(false);
  const [loadedKey, setLoadedKey] = useState(key);
  const busy = useRef(false);
  const generation = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const context = useRef({ workspaceId, userId, active, scopeKey, key });
  context.current = { workspaceId, userId, active, scopeKey, key };
  const confirmMutation = useMutation({
    mutationFn: ({ input, signal }: { input: SquadConstructionConfirmation; signal: AbortSignal }) => api.confirmSquadConstruction(workspaceId, input, signal),
    retry: false,
  });
  const receiptMutation = useMutation({
    mutationFn: ({ input, signal }: { input: SquadConstructionConfirmation; signal: AbortSignal }) => api.getSquadConstructionReceipt(workspaceId, input.client_request_id, signal),
    retry: false,
  });
  const read = useCallback(() => {
    const raw = storage.getItem(key);
    return raw ? PendingListSchema.parse(JSON.parse(raw)).filter((item) => item.suggestion.workspace_id === workspaceId) : [];
  }, [key, storage, workspaceId]);
  const replaceRequests = useCallback((next: SquadConstructionConfirmation[]) => {
    requestsRef.current = next;
    setRequests(next);
  }, []);
  useEffect(() => {
    storageDirty.current = false;
    setLoadedKey(key);
    try { replaceRequests(userId ? read() : []); setStorageFailed(false); }
    catch { replaceRequests([]); setStorageFailed(true); }
  }, [key, read, replaceRequests, userId]);
  const invalidate = useCallback(() => {
    generation.current++;
    controller.current?.abort();
    busy.current = false;
  }, []);
  const stop = useCallback(() => {
    invalidate();
    setPending(false);
  }, [invalidate]);
  useEffect(() => {
    stop();
    setStatus("idle");
    return invalidate;
  }, [active, workspaceId, userId, scopeKey, stop, invalidate]);

  const persist = (input: SquadConstructionConfirmation, remove: boolean) => {
    // Merge against storage to avoid removing a different tab's pending draft.
    let saved: SquadConstructionConfirmation[];
    try { saved = read(); } catch { saved = requestsRef.current; setStorageFailed(true); }
    const merged = new Map([...saved, ...(storageDirty.current ? requestsRef.current : [])].map((item) => [item.client_request_id, item]));
    if (remove) merged.delete(input.client_request_id);
    else merged.set(input.client_request_id, input);
    const next = [...merged.values()];
    replaceRequests(next);
    try {
      if (next.length) storage.setItem(key, JSON.stringify(next));
      else storage.removeItem(key);
      storageDirty.current = false;
    } catch { storageDirty.current = true; setStorageFailed(true); }
  };
  const run = async (input: SquadConstructionConfirmation, recover: boolean) => {
    if (busy.current || !active || !userId || input.suggestion.workspace_id !== workspaceId) return;
    busy.current = true;
    const token = ++generation.current;
    const started = { ...context.current };
    const abort = new AbortController();
    controller.current = abort;
    const isCurrent = () => token === generation.current && context.current.active &&
      context.current.workspaceId === started.workspaceId && context.current.userId === started.userId && context.current.scopeKey === started.scopeKey;
    setPending(true); setStatus("idle");
    if (!recover) persist(input, false);
    let receipt: SquadConstructionReceipt;
    try {
      receipt = await (recover ? receiptMutation : confirmMutation).mutateAsync({ input, signal: abort.signal });
      if (!isCurrent()) return;
      if (receipt.client_request_id !== input.client_request_id) throw new Error("Mismatched construction receipt");
    } catch {
      if (isCurrent()) setStatus("failed");
      return;
    } finally {
      if (isCurrent()) { busy.current = false; setPending(false); }
    }
    if (!isCurrent()) return;
    persist(input, true);
    onBuilt(receipt);
  };
  return {
    requests: loadedKey === key ? requests : [], pending, status, storageFailed,
    confirm: (input: SquadConstructionConfirmation) => run(input, false),
    recover: (input: SquadConstructionConfirmation) => run(input, true),
    cancel: () => { stop(); setStatus("cancelled"); },
  };
}
