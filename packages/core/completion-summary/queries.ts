import { queryOptions } from "@tanstack/react-query";
import { api } from "../api";

export const completionSummaryKeys = {
  agent: (wsId: string, agentId: string, installationId: string) => ["completion-summary", wsId, agentId, installationId] as const,
};

export const agentCompletionSummaryOptions = (wsId: string, agentId: string, installationId: string) =>
  queryOptions({
    queryKey: completionSummaryKeys.agent(wsId, agentId, installationId),
    queryFn: () => api.getAgentCompletionSummary(agentId, installationId),
    enabled: !!wsId && !!agentId && !!installationId,
    retry: false,
    refetchInterval: (query) => {
      const status = query.state.data?.last_delivery?.status;
      return query.state.status === "success" && query.state.dataUpdateCount < 13 &&
        (status === "pending" || status === "sending") ? 5_000 : false;
    },
  });
