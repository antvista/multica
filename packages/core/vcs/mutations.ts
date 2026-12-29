import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { githubKeys } from "../github/queries";
import { issueKeys } from "../issues/queries";
import type { GitLabMergeOptions, GitLabMergeRequestSnapshot, AgentGitLabMergePermission } from "../types/vcs";
import { vcsKeys } from "./queries";

export function useUpdateAgentGitLabMergePermissions(wsId: string, agentId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (permissions: AgentGitLabMergePermission[]) => api.updateAgentGitLabMergePermissions(agentId, permissions),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: vcsKeys.all(wsId) }); },
  });
}

export function useCheckVCSConnection(wsId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (connectionId: string) => api.checkVCSConnection(wsId, connectionId),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: vcsKeys.all(wsId) }); },
  });
}

export function useUpdateVCSConnectionToken(wsId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ connectionId, token }: { connectionId: string; token: string }) =>
      api.updateVCSConnectionToken(wsId, connectionId, token),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: vcsKeys.all(wsId) }); },
  });
}

export function useLinkGitLabMergeRequest(wsId: string, issueId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (url: string) => api.linkGitLabMergeRequest(issueId, url),
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: githubKeys.pullRequests(issueId) }),
        qc.invalidateQueries({ queryKey: issueKeys.all(wsId) }),
      ]);
    },
  });
}

export function useGitLabMergeAction(wsId: string, issueId: string, pullRequestId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (action: { kind: "merge" | "authorize"; options: GitLabMergeOptions; agentId?: string } | { kind: "revoke" }) => {
      if (action.kind === "revoke") return api.revokeGitLabMergeAuthorization(issueId, pullRequestId);
      if (action.kind === "merge") return api.mergeGitLabMergeRequest(issueId, pullRequestId, action.options);
      return api.authorizeGitLabMergeRequest(issueId, pullRequestId, { ...action.options, agent_id: action.agentId ?? "" });
    },
    onSuccess: async (snapshot: GitLabMergeRequestSnapshot | void) => {
      if (snapshot) qc.setQueryData(vcsKeys.mergeRequest(wsId, issueId, pullRequestId), snapshot);
      await Promise.all([
        qc.invalidateQueries({ queryKey: vcsKeys.mergeRequest(wsId, issueId, pullRequestId) }),
        qc.invalidateQueries({ queryKey: githubKeys.pullRequests(issueId) }),
        qc.invalidateQueries({ queryKey: issueKeys.all(wsId) }),
      ]);
    },
  });
}
