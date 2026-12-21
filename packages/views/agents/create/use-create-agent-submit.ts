"use client";

import { useEffect, useRef, useState } from "react";
import { useAuthStore } from "@multica/core/auth";
import { getCurrentSlug, getCurrentWsId } from "@multica/core/platform";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { buildCreateAgentDraftRequest, buildCreateAgentRequest, type AgentDraft } from "@multica/core/agents";
import { clearManualDraftForOwner } from "./use-manual-draft-sync";
import { api, ApiError } from "@multica/core/api";
import { useWorkspaceId } from "@multica/core/hooks";
import { useWorkspacePaths } from "@multica/core/paths";
import type { Agent } from "@multica/core/types";
import {
  cacheAgentResponse,
  workspaceKeys,
} from "@multica/core/workspace/queries";
import { useNavigation } from "../../navigation";
import { withSquadParam } from "./squad-param";
import { useT } from "../../i18n";

interface AgentCreateErrors {
  nameError: string | null;
  formError: string | null;
}

export function classifyAgentCreateError(
  error: unknown,
  fallbackMessage: string,
  conflictMessage: string,
): AgentCreateErrors {
  const message =
    error instanceof Error && error.message ? error.message : fallbackMessage;
  return error instanceof ApiError && error.status === 409
    ? { nameError: conflictMessage, formError: null }
    : { nameError: null, formError: message };
}

/**
 * Commits the draft and leaves the creation flow.
 *
 * Deliberately not optimistic: the flow navigates away on success, so the agent
 * has to exist before the destination renders. A failed squad join is reported
 * as a warning instead of failing the create — the agent is already committed
 * at that point and a retry would duplicate it.
 */
export function useCreateAgentSubmit(options: {
  mode?: "bound" | "draft";
  draft: AgentDraft;
  runtimeId: string | null;
  /** Provider of `runtimeId`, so settings it cannot run are not submitted. */
  runtimeProvider?: string;
  squadId: string | null;
  /** Creation-source attribution for the `agent_created` analytics event. */
  template?: string;
  duplicateSource?: Agent | null;
  /** Runs after the agent is committed, before navigation. */
  onCreated?: (agent: Agent) => Promise<void> | void;
}) {
  const { t } = useT("agents");
  const wsId = useWorkspaceId();
  const paths = useWorkspacePaths();
  const navigation = useNavigation();
  const qc = useQueryClient();

  const [creating, setCreating] = useState(false);
  const submitting = useRef(false);
  const committed = useRef(false);
  const mounted = useRef(true);
  const isDraft = options.mode === "draft";
  const flow = useRef({ wsId, isDraft });
  flow.current = { wsId, isDraft };
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const [nameError, setNameError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const {
    draft,
    runtimeId,
    runtimeProvider,
    squadId,
    template,
    duplicateSource,
    onCreated,
  } = options;

  const create = async () => {
    if ((!isDraft && !runtimeId) || submitting.current || committed.current || !mounted.current) return;
    const slug = getCurrentSlug();
    const workspaceId = getCurrentWsId();
    const userId = useAuthStore.getState?.().user?.id ?? null;
    const stillCurrent = () => mounted.current && flow.current.wsId === wsId && flow.current.isDraft === isDraft &&
      getCurrentSlug() === slug && getCurrentWsId() === workspaceId &&
      (useAuthStore.getState?.().user?.id ?? null) === userId;
    const notifyCreated = async (agent: Agent) => {
      try {
        await onCreated?.(agent);
      } catch (error) {
        if (stillCurrent()) toast.warning(error instanceof Error ? error.message : t(($) => $.creation_studio.create_failed));
      }
    };
    submitting.current = true;
    setCreating(true);
    setNameError(null);
    setFormError(null);
    try {
      const agent = await api.createAgent(
        isDraft ? buildCreateAgentDraftRequest(draft) : buildCreateAgentRequest({
          draft,
          runtimeId: runtimeId!,
          runtimeProvider,
          template,
          duplicateSource,
        }),
      );
      if (!agent.id) throw new Error(t(($) => $.creation_studio.create_failed));
      committed.current = true;
      if (!stillCurrent()) return;

      if (!isDraft && squadId) {
        try {
          await api.addSquadMember(squadId, {
            member_type: "agent",
            member_id: agent.id,
          });
          await Promise.all([
            qc.invalidateQueries({
              queryKey: [...workspaceKeys.squads(wsId), squadId, "members"],
            }),
            qc.invalidateQueries({
              queryKey: [...workspaceKeys.squads(wsId), squadId],
            }),
          ]);
        } catch (error) {
          toast.warning(
            t(($) => $.create_dialog.squad_join_failed_toast, {
              name: agent.name || draft.name.trim(),
              error: error instanceof Error ? error.message : "unknown error",
            }),
          );
        }
      }

      if (!stillCurrent()) return;
      if (isDraft) {
        cacheAgentResponse(qc, wsId, agent);
        clearManualDraftForOwner(null, "draft");
        await notifyCreated(agent);
      } else {
        await notifyCreated(agent);
        if (!stillCurrent()) return;
        cacheAgentResponse(qc, wsId, agent);
      }
      if (!stillCurrent()) return;
      // The create response is authoritative enough to open immediately.
      // Reconcile other list projections in the background instead of making
      // navigation wait on a second network request.
      void qc.invalidateQueries({ queryKey: workspaceKeys.agents(wsId) });
      // Replace, not push: back from the done step must not reopen a form
      // whose agent already exists.
      navigation.replace(isDraft ? paths.agentDetail(agent.id) : withSquadParam(paths.newAgentDone(agent.id), squadId));
    } catch (error) {
      if (!stillCurrent()) return;
      const nextErrors = classifyAgentCreateError(
        error,
        t(($) => $.creation_studio.create_failed),
        t(($) => $.creation_studio.name_conflict),
      );
      setNameError(nextErrors.nameError);
      setFormError(nextErrors.formError);
      if (!committed.current) {
        submitting.current = false;
        setCreating(false);
      }
    }
  };

  return {
    create,
    creating,
    nameError,
    formError,
    clearNameError: () => setNameError(null),
  };
}
