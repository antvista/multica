export type CompletionSummaryDeliveryStatus =
  | "pending" | "sending" | "sent" | "failed" | "cancelled" | "unknown";

export interface CompletionSummaryTarget {
  id: string;
  installation_id: string;
  channel_type: string;
  chat_id: string;
  chat_type: string;
  label: string;
}

export interface CompletionSummaryDelivery {
  id: string;
  issue_id: string;
  issue_identifier: string;
  status: CompletionSummaryDeliveryStatus;
  title: string;
  attempts: number;
  error: string | null;
  delivered_at: string | null;
  created_at: string;
}

export interface AgentCompletionSummary {
  enabled: boolean;
  can_manage: boolean;
  available: boolean;
  target_id: string | null;
  targets: CompletionSummaryTarget[];
  last_delivery: CompletionSummaryDelivery | null;
}

export interface UpdateAgentCompletionSummaryRequest {
  enabled: boolean;
  target_id: string | null;
}
