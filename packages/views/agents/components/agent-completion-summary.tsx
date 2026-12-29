"use client";

import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useWorkspaceId } from "@multica/core/hooks";
import {
  agentCompletionSummaryOptions,
  useUpdateAgentCompletionSummary,
  useRetryAgentCompletionSummary,
} from "@multica/core/completion-summary";
import type { AgentCompletionSummary as Summary, CompletionSummaryTarget } from "@multica/core/types/completion-summary";
import { Button } from "@multica/ui/components/ui/button";
import { Switch } from "@multica/ui/components/ui/switch";
import { Label } from "@multica/ui/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@multica/ui/components/ui/select";
import { SettingsCard, SettingsRow, SettingsSection } from "../../settings/components/settings-layout";
import { useT } from "../../i18n";

export function AgentCompletionSummary({ agentId, installationId, hasBinding = true }: { agentId: string; installationId: string; hasBinding?: boolean }) {
  const wsId = useWorkspaceId();
  return <ScopedSummary key={`${wsId}:${agentId}:${installationId}`} wsId={wsId} agentId={agentId} installationId={installationId} hasBinding={hasBinding} />;
}

function ScopedSummary({ wsId, agentId, installationId, hasBinding }: { wsId: string; agentId: string; installationId: string; hasBinding: boolean }) {
  const { t } = useT("agents");
  const query = useQuery(agentCompletionSummaryOptions(wsId, agentId, installationId));
  if (query.isError) {
    if (!hasBinding) return null;
    const unsupported = "status" in query.error && query.error.status === 404;
    return <SettingsSection title={t(($) => $.completion_summary.title)}>
      <p role={unsupported ? undefined : "alert"} className="text-caption text-muted-foreground">
        {unsupported ? t(($) => $.completion_summary.unsupported) : query.error.message}
      </p>
      {!unsupported ? <Button type="button" size="sm" variant="outline" onClick={() => void query.refetch()}>{t(($) => $.completion_summary.reload)}</Button> : null}
    </SettingsSection>;
  }
  const data = query.data;
  if (!data || (!hasBinding && !data.available && data.targets.length === 0 && !data.enabled)) return null;
  return <SummarySettings wsId={wsId} agentId={agentId} installationId={installationId} data={data} />;
}

function targetLabel(target: CompletionSummaryTarget) {
  const provider = ({ lark: "Feishu", feishu: "Feishu", slack: "Slack", dingtalk: "DingTalk", wecom: "WeCom", telegram: "Telegram" } as Record<string, string>)[target.channel_type];
  return provider ? `${provider} · ${target.label}` : target.label;
}

function SummarySettings({ wsId, agentId, installationId, data }: { wsId: string; agentId: string; installationId: string; data: Summary }) {
  const { t } = useT("agents");
  const id = useId();
  const update = useUpdateAgentCompletionSummary(wsId, agentId, installationId);
  const retry = useRetryAgentCompletionSummary(wsId, agentId, installationId);
  const [draft, setDraft] = useState<{ enabled: boolean; target_id: string | null } | null>(null);
  const savedTarget = data.targets.some((target) => target.id === data.target_id)
    ? data.target_id
    : data.targets.length === 1 ? data.targets[0]!.id : null;
  const value = draft ?? { enabled: data.enabled, target_id: savedTarget };
  const pending = update.isPending || retry.isPending;
  const locked = !data.can_manage || pending;
  const validTarget = data.targets.some((target) => target.id === value.target_id);
  const canEnable = data.available && data.targets.length > 0;
  const dirty = draft !== null && (value.enabled !== data.enabled || value.target_id !== data.target_id);
  const delivery = data.last_delivery;
  const status = delivery?.status;
  const statusLabel = status === "pending" ? t(($) => $.completion_summary.status.pending)
    : status === "sending" ? t(($) => $.completion_summary.status.sending)
    : status === "sent" ? t(($) => $.completion_summary.status.sent)
    : status === "failed" ? t(($) => $.completion_summary.status.failed)
    : status === "cancelled" ? t(($) => $.completion_summary.status.cancelled)
    : t(($) => $.completion_summary.status.unknown);
  const items = data.targets.map((target) => ({ value: target.id, label: targetLabel(target) }));

  return <SettingsSection title={t(($) => $.completion_summary.title)} description={t(($) => $.completion_summary.constraint)}>
    <SettingsCard>
      <SettingsRow label={<Label htmlFor={`${id}-enabled`}>{t(($) => $.completion_summary.enabled)}</Label>} description={t(($) => $.completion_summary.disable_hint)}>
        <Switch id={`${id}-enabled`} checked={value.enabled} disabled={locked || (!canEnable && !value.enabled)}
          onCheckedChange={(enabled) => setDraft({ ...value, enabled })} />
      </SettingsRow>
      {data.targets.length > 0 ? <SettingsRow label={<Label htmlFor={`${id}-target`}>{t(($) => $.completion_summary.target)}</Label>} size="select-wide">
        {data.targets.length === 1 ? <span className="block break-words text-label">{items[0]!.label}</span> :
          <Select items={items} value={value.target_id} onValueChange={(target_id) => setDraft({ ...value, target_id })}>
            <SelectTrigger id={`${id}-target`} aria-label={t(($) => $.completion_summary.target)} disabled={locked} className="w-full min-w-0">
              <SelectValue placeholder={t(($) => $.completion_summary.choose_target)} />
            </SelectTrigger>
            <SelectContent>{items.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
          </Select>}
      </SettingsRow> : null}
      {!canEnable ? <p className="px-4 py-3 text-caption text-muted-foreground">{data.targets.length === 0 ? t(($) => $.completion_summary.no_target) : t(($) => $.completion_summary.unavailable)}</p> : null}
      {!data.can_manage ? <p className="px-4 py-3 text-caption text-muted-foreground">{t(($) => $.completion_summary.readonly)}</p> : null}
      {delivery ? <div className="space-y-2 px-4 py-3 text-caption">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-muted-foreground">{t(($) => $.completion_summary.last_delivery)}</span>
          <span role="status">{statusLabel}</span>
        </div>
        <p className="break-words">{delivery.issue_identifier} {delivery.title}</p>
        <p className="text-muted-foreground">{t(($) => $.completion_summary.attempts, { count: delivery.attempts })}</p>
        {delivery.delivered_at || delivery.created_at ? <time className="block text-muted-foreground" dateTime={delivery.delivered_at ?? delivery.created_at}>{delivery.delivered_at ?? delivery.created_at}</time> : null}
        {delivery.error ? <p role="alert" className="break-words text-destructive">{delivery.error}</p> : null}
        {status === "failed" && data.can_manage ? <div className="space-y-2">
          <p className="text-muted-foreground">{t(($) => $.completion_summary.retry_hint)}</p>
          <Button type="button" size="sm" variant="outline" disabled={pending || !data.enabled || !canEnable} aria-busy={retry.isPending || undefined}
            onClick={async () => { try { await retry.mutateAsync(delivery.id); } catch { /* Mutation error stays visible. */ } }}>{t(($) => $.completion_summary.retry)}</Button>
        </div> : null}
      </div> : null}
    </SettingsCard>
    {update.error || retry.error ? <p role="alert" className="text-caption text-destructive">{(update.error ?? retry.error)?.message}</p> : null}
    {data.can_manage ? <div className="flex justify-end">
      <Button type="button" size="sm" disabled={pending || !dirty || (value.enabled && (!canEnable || !validTarget))} aria-busy={update.isPending || undefined}
        onClick={async () => {
          try { await update.mutateAsync({ enabled: value.enabled, target_id: value.enabled ? value.target_id : null }); setDraft(null); }
          catch { /* Preserve draft on failure. */ }
        }}>{t(($) => $.completion_summary.save)}</Button>
    </div> : null}
  </SettingsSection>;
}
