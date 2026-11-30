import { queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { workspaceKeys } from "../workspace/queries";

export const skillVersionKeys = {
  history: (wsId: string, skillId: string) => ["workspaces", wsId, "skills", skillId, "versions"] as const,
  assignments: (wsId: string, agentId: string) => ["workspaces", wsId, "agents", agentId, "skill-versions"] as const,
  task: (wsId: string, taskId: string) => ["workspaces", wsId, "tasks", taskId, "skill-versions"] as const,
};

export function skillVersionsOptions(wsId: string, skillId: string) {
  return queryOptions({ queryKey: skillVersionKeys.history(wsId, skillId), queryFn: () => api.listSkillVersions(skillId), enabled: !!wsId && !!skillId });
}

export function agentSkillVersionsOptions(wsId: string, agentId: string) {
  return queryOptions({ queryKey: skillVersionKeys.assignments(wsId, agentId), queryFn: () => api.listAgentSkills(agentId), enabled: !!wsId && !!agentId });
}

export function taskSkillVersionsOptions(wsId: string, taskId: string) {
  return queryOptions({ queryKey: skillVersionKeys.task(wsId, taskId), queryFn: () => api.getTaskSkillVersions(taskId), enabled: !!wsId && !!taskId, staleTime: 0 });
}

export function usePublishSkillVersion(wsId: string, skillId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (data: { request_id: string; expected_updated_at: string }) => api.publishSkillVersion(skillId, data),
    onSuccess: async () => { await client.invalidateQueries({ queryKey: workspaceKeys.all(wsId) }); },
  });
}

export function useSelectPublishedSkillVersion(wsId: string, skillId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (versionId: string) => api.setPublishedSkillVersion(skillId, versionId),
    onSuccess: async () => { await client.invalidateQueries({ queryKey: workspaceKeys.all(wsId) }); },
  });
}

export function usePinAgentSkillVersion(wsId: string, agentId: string, skillId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (versionId: string | null) => api.setAgentSkillVersion(agentId, skillId, versionId),
    onSuccess: async () => { await client.invalidateQueries({ queryKey: workspaceKeys.all(wsId) }); },
  });
}
