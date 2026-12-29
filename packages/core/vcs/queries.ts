import { queryOptions } from "@tanstack/react-query";
import { api } from "../api";

export const vcsKeys = {
  all: (wsId: string) => ["vcs", wsId] as const,
  connections: (wsId: string) => [...vcsKeys.all(wsId), "connections"] as const,
  agentPermissions: (wsId: string, agentId: string) => [...vcsKeys.all(wsId), "agent-permissions", agentId] as const,
  mergeRequest: (wsId: string, issueId: string, pullRequestId: string) =>
    [...vcsKeys.all(wsId), "gitlab", issueId, pullRequestId] as const,
};

export const gitLabMergeRequestOptions = (wsId: string, issueId: string, pullRequestId: string) =>
  queryOptions({
    queryKey: vcsKeys.mergeRequest(wsId, issueId, pullRequestId),
    queryFn: () => api.getGitLabMergeRequest(issueId, pullRequestId),
    enabled: !!wsId && !!issueId && !!pullRequestId,
    staleTime: 0,
    retry: false,
  });

export const agentGitLabMergePermissionsOptions = (wsId: string, agentId: string) =>
  queryOptions({
    queryKey: vcsKeys.agentPermissions(wsId, agentId),
    queryFn: () => api.getAgentGitLabMergePermissions(agentId),
    enabled: !!wsId && !!agentId,
    retry: false,
  });

export const vcsConnectionsOptions = (wsId: string) =>
  queryOptions({
    queryKey: vcsKeys.connections(wsId),
    queryFn: () => api.listVCSConnections(wsId),
    enabled: !!wsId,
  });
