import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import type { UpdateAgentCompletionSummaryRequest } from "../types/completion-summary";
import { completionSummaryKeys } from "./queries";

export function useUpdateAgentCompletionSummary(wsId: string, agentId: string, installationId: string) {
  const qc = useQueryClient();
  const queryKey = completionSummaryKeys.agent(wsId, agentId, installationId);
  return useMutation({
    mutationFn: (input: UpdateAgentCompletionSummaryRequest) => api.updateAgentCompletionSummary(agentId, installationId, input),
    onSuccess: async (data) => {
      qc.setQueryData(queryKey, data);
      await qc.invalidateQueries({ queryKey });
    },
  });
}

export function useRetryAgentCompletionSummary(wsId: string, agentId: string, installationId: string) {
  const qc = useQueryClient();
  const queryKey = completionSummaryKeys.agent(wsId, agentId, installationId);
  return useMutation({
    mutationFn: (deliveryId: string) => api.retryAgentCompletionSummary(agentId, installationId, deliveryId),
    onSuccess: async (data) => {
      qc.setQueryData(queryKey, data);
      await qc.invalidateQueries({ queryKey });
    },
  });
}
