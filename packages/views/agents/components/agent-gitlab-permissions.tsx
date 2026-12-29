"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useConfigStore } from "@multica/core/config";
import { useWorkspaceId } from "@multica/core/hooks";
import { agentGitLabMergePermissionsOptions, vcsConnectionsOptions, useUpdateAgentGitLabMergePermissions } from "@multica/core/vcs";
import type { AgentGitLabMergePermission, VCSConnection } from "@multica/core/types/vcs";
import { GitBranch, Plus, X } from "@multica/ui/icons";
import { IconButton } from "@multica/ui/components/common/icon-button";
import { Button } from "@multica/ui/components/ui/button";
import { Switch } from "@multica/ui/components/ui/switch";
import { Input } from "@multica/ui/components/ui/input";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { Label } from "@multica/ui/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@multica/ui/components/ui/select";
import { SettingsCard, SettingsRow, SettingsSection } from "../../settings/components/settings-layout";
import { useT } from "../../i18n";

type DraftProps = { value: AgentGitLabMergePermission[]; onChange: (value: AgentGitLabMergePermission[]) => void };

export function AgentGitLabPermissions(props: DraftProps | { agentId: string }) {
  const available = useConfigStore((state) => state.vcsIntegrationAvailable);
  return available ? <ConnectedPermissions {...props} /> : null;
}

function ConnectedPermissions(props: DraftProps | { agentId: string }) {
  const wsId = useWorkspaceId();
  const connections = useQuery(vcsConnectionsOptions(wsId));
  if (connections.data?.agent_merge_permissions_supported !== true || connections.data.available === false) return null;
  const gitlab = connections.data.connections.filter((connection) => connection.provider === "gitlab");
  if ("agentId" in props) return <SavedPermissions key={`${wsId}:${props.agentId}`} wsId={wsId} agentId={props.agentId} connections={gitlab} />;
  return <GitLabPermissionsEditor {...props} connections={gitlab} canManage={connections.data.can_manage === true && connections.data.configured === true} />;
}

function SavedPermissions({ wsId, agentId, connections }: { wsId: string; agentId: string; connections: VCSConnection[] }) {
  const { t } = useT("agents");
  const query = useQuery(agentGitLabMergePermissionsOptions(wsId, agentId));
  const mutation = useUpdateAgentGitLabMergePermissions(wsId, agentId);
  const [edited, setEdited] = useState<AgentGitLabMergePermission[] | null>(null);
  if (query.isError) return <p role="alert">{query.error.message}</p>;
  if (!query.data || !query.data.available) return null;
  const value = edited ?? query.data.permissions;
  return <GitLabPermissionsEditor value={value} onChange={setEdited} connections={connections}
    canManage={query.data.can_manage === true} disabled={mutation.isPending}>
    {query.data.can_manage ? <Button type="button" size="sm" disabled={edited === null || mutation.isPending || !validPermissions(value)} aria-busy={mutation.isPending || undefined}
      onClick={async () => {
        try { await mutation.mutateAsync(value); setEdited(null); } catch { /* Keep edits on failure. */ }
      }}>{t(($) => $.gitlab_permissions.save)}</Button> : null}
    {mutation.error ? <p role="alert" className="w-full text-caption text-destructive">{mutation.error.message}</p> : null}
  </GitLabPermissionsEditor>;
}

export function validPermissions(value: AgentGitLabMergePermission[]) {
  return value.every((permission) => permission.connection_id.trim() && permission.project_path.trim() &&
    permission.target_branches.length > 0 && permission.target_branches.every((branch) => branch.trim() && !/[*?[\]]/.test(branch)));
}

export function GitLabPermissionsEditor({ value, onChange, connections, canManage, disabled = false, children }: DraftProps & {
  connections: VCSConnection[]; canManage: boolean; disabled?: boolean; children?: ReactNode;
}) {
  const { t } = useT("agents");
  const locked = !canManage || disabled;
  const update = (index: number, permission: AgentGitLabMergePermission) => onChange(value.map((item, i) => i === index ? permission : item));

  return (
    <SettingsSection
      title={t(($) => $.gitlab_permissions.title)}
      description={t(($) => $.gitlab_permissions.hint)}
      action={canManage ? (
        <Button type="button" variant="outline" size="sm" disabled={disabled || connections.length === 0} onClick={() => onChange([...value, {
          connection_id: "", project_path: "", target_branches: [], allow_squash: false, allow_remove_source_branch: false,
        }])}>
          <Plus aria-hidden className="size-4" />
          {t(($) => $.gitlab_permissions.add)}
        </Button>
      ) : undefined}
    >
      <div className="space-y-4">
        {value.map((permission, index) => (
          <PermissionRow key={index} index={index} permission={permission} connections={connections} disabled={locked}
            onChange={(next) => update(index, next)} onRemove={canManage ? () => onChange(value.filter((_, i) => i !== index)) : undefined} />
        ))}
        {!canManage ? <p className="text-caption text-muted-foreground">{t(($) => $.gitlab_permissions.readonly)}</p> : null}
        {!validPermissions(value) ? <p role="alert" className="text-caption text-destructive">{t(($) => $.gitlab_permissions.invalid)}</p> : null}
        {children ? <div className="flex flex-wrap items-center justify-end gap-3">{children}</div> : null}
      </div>
    </SettingsSection>
  );
}

function PermissionRow({ index, permission, connections, disabled, onChange, onRemove }: {
  index: number; permission: AgentGitLabMergePermission; connections: VCSConnection[]; disabled: boolean;
  onChange: (value: AgentGitLabMergePermission) => void; onRemove?: () => void;
}) {
  const { t } = useT("agents");
  const id = useId();
  const [branches, setBranches] = useState(permission.target_branches.join(", "));
  useEffect(() => {
    const parsed = [...new Set(branches.split(/[,\n]/).map((branch) => branch.trim()).filter(Boolean))];
    if (JSON.stringify(parsed) !== JSON.stringify(permission.target_branches)) setBranches(permission.target_branches.join(", "));
  }, [branches, permission.target_branches]);
  const items = connections.map((connection) => ({ value: connection.id, label: `${connection.account_login} · ${connection.instance_url}` }));

  return (
    <SettingsCard>
      <div className="flex min-w-0 items-center justify-between gap-3 px-4 py-3">
        <h4 className="flex min-w-0 items-center gap-2 text-label font-medium">
          <GitBranch aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          {t(($) => $.gitlab_permissions.scope_title, { count: index + 1 })}
        </h4>
        {onRemove ? (
          <IconButton type="button" variant="ghost" size="icon-xs" label={t(($) => $.gitlab_permissions.remove)} disabled={disabled} onClick={onRemove}>
            <X aria-hidden className="size-4" />
          </IconButton>
        ) : null}
      </div>
      <SettingsRow label={<Label htmlFor={`${id}-connection`}>{t(($) => $.gitlab_permissions.connection)}</Label>} size="text">
        <Select items={items} value={permission.connection_id || null} onValueChange={(connectionId) => onChange({ ...permission, connection_id: connectionId ?? "" })}>
          <SelectTrigger id={`${id}-connection`} aria-label={t(($) => $.gitlab_permissions.connection)} disabled={disabled} className="w-full min-w-0">
            <SelectValue placeholder={t(($) => $.gitlab_permissions.connection)} />
          </SelectTrigger>
          <SelectContent>{items.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
        </Select>
      </SettingsRow>
      <SettingsRow label={<Label htmlFor={`${id}-project`}>{t(($) => $.gitlab_permissions.project)}</Label>} size="text">
        <Input id={`${id}-project`} value={permission.project_path} disabled={disabled} placeholder={t(($) => $.gitlab_permissions.project_placeholder)}
          className="font-mono text-label" onChange={(event) => onChange({ ...permission, project_path: event.target.value })} />
      </SettingsRow>
      <SettingsRow label={<Label htmlFor={`${id}-branches`}>{t(($) => $.gitlab_permissions.branches)}</Label>} size="text" align="start"
        description={<span id={`${id}-branches-hint`}>{t(($) => $.gitlab_permissions.branches_hint)}</span>}>
        <Textarea id={`${id}-branches`} aria-describedby={`${id}-branches-hint`} value={branches} disabled={disabled} rows={2}
          className="min-h-20 resize-y font-mono text-label" placeholder={t(($) => $.gitlab_permissions.branches_placeholder)}
          onChange={(event) => {
            setBranches(event.target.value);
            onChange({ ...permission, target_branches: [...new Set(event.target.value.split(/[,\n]/).map((branch) => branch.trim()).filter(Boolean))] });
          }} />
      </SettingsRow>
      <SettingsRow label={<Label htmlFor={`${id}-squash`}>{t(($) => $.gitlab_permissions.squash)}</Label>}>
        <Switch id={`${id}-squash`} checked={permission.allow_squash} disabled={disabled}
          onCheckedChange={(checked) => onChange({ ...permission, allow_squash: checked })} />
      </SettingsRow>
      <SettingsRow label={<Label htmlFor={`${id}-remove-source`}>{t(($) => $.gitlab_permissions.remove_source_branch)}</Label>}>
        <Switch id={`${id}-remove-source`} checked={permission.allow_remove_source_branch} disabled={disabled}
          onCheckedChange={(checked) => onChange({ ...permission, allow_remove_source_branch: checked })} />
      </SettingsRow>
    </SettingsCard>
  );
}
