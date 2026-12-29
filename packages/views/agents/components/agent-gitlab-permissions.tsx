"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useConfigStore } from "@multica/core/config";
import { useWorkspaceId } from "@multica/core/hooks";
import { agentGitLabMergePermissionsOptions, vcsConnectionsOptions, useUpdateAgentGitLabMergePermissions } from "@multica/core/vcs";
import type { AgentGitLabMergePermission, VCSConnection } from "@multica/core/types/vcs";
import { Button } from "@multica/ui/components/ui/button";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import { Input } from "@multica/ui/components/ui/input";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { Label } from "@multica/ui/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@multica/ui/components/ui/select";
import { SettingsCard, SettingsSection } from "../../settings/components/settings-layout";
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
    {query.data.can_manage ? <Button type="button" disabled={edited === null || mutation.isPending || !validPermissions(value)} aria-busy={mutation.isPending || undefined}
      onClick={async () => {
        try { await mutation.mutateAsync(value); setEdited(null); } catch { /* Keep edits on failure. */ }
      }}>{t(($) => $.gitlab_permissions.save)}</Button> : null}
    {mutation.error ? <p role="alert" className="text-caption text-destructive">{mutation.error.message}</p> : null}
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
  return <SettingsSection title={t(($) => $.gitlab_permissions.title)} description={t(($) => $.gitlab_permissions.hint)}>
    <SettingsCard><div className="space-y-4 p-4">
      {value.map((permission, index) => <PermissionRow key={index} permission={permission} connections={connections} disabled={locked}
        onChange={(next) => update(index, next)} onRemove={canManage ? () => onChange(value.filter((_, i) => i !== index)) : undefined} />)}
      {canManage ? <Button type="button" variant="outline" size="sm" disabled={disabled || connections.length === 0} onClick={() => onChange([...value, {
        connection_id: "", project_path: "", target_branches: [], allow_squash: false, allow_remove_source_branch: false,
      }])}>{t(($) => $.gitlab_permissions.add)}</Button> : <p className="text-caption text-muted-foreground">{t(($) => $.gitlab_permissions.readonly)}</p>}
      {!validPermissions(value) ? <p role="alert" className="text-caption text-destructive">{t(($) => $.gitlab_permissions.invalid)}</p> : null}
      {children}
    </div></SettingsCard>
  </SettingsSection>;
}

function PermissionRow({ permission, connections, disabled, onChange, onRemove }: {
  permission: AgentGitLabMergePermission; connections: VCSConnection[]; disabled: boolean;
  onChange: (value: AgentGitLabMergePermission) => void; onRemove?: () => void;
}) {
  const { t } = useT("agents");
  const [branches, setBranches] = useState(permission.target_branches.join(", "));
  useEffect(() => {
    const parsed = [...new Set(branches.split(/[,\n]/).map((branch) => branch.trim()).filter(Boolean))];
    if (JSON.stringify(parsed) !== JSON.stringify(permission.target_branches)) setBranches(permission.target_branches.join(", "));
  }, [branches, permission.target_branches]);
  const items = connections.map((connection) => ({ value: connection.id, label: `${connection.account_login} · ${connection.instance_url}` }));
  return <div className="space-y-3 rounded-md border p-3">
    <Label>{t(($) => $.gitlab_permissions.connection)}</Label>
    <Select items={items} value={permission.connection_id || null} onValueChange={(id) => onChange({ ...permission, connection_id: id ?? "" })}>
      <SelectTrigger aria-label={t(($) => $.gitlab_permissions.connection)} disabled={disabled} className="w-full"><SelectValue placeholder={t(($) => $.gitlab_permissions.connection)} /></SelectTrigger>
      <SelectContent>{items.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
    </Select>
    <Label className="block space-y-1"><span>{t(($) => $.gitlab_permissions.project)}</span><Input value={permission.project_path} disabled={disabled} placeholder={t(($) => $.gitlab_permissions.project_placeholder)}
      onChange={(event) => onChange({ ...permission, project_path: event.target.value })} /></Label>
    <Label className="block space-y-1"><span>{t(($) => $.gitlab_permissions.branches)}</span><Textarea value={branches} disabled={disabled} rows={2} placeholder={t(($) => $.gitlab_permissions.branches_placeholder)}
      onChange={(event) => {
        setBranches(event.target.value);
        onChange({ ...permission, target_branches: [...new Set(event.target.value.split(/[,\n]/).map((branch) => branch.trim()).filter(Boolean))] });
      }} /></Label>
    <Label className="flex items-center gap-2"><Checkbox checked={permission.allow_squash} disabled={disabled} onCheckedChange={(checked) => onChange({ ...permission, allow_squash: checked === true })} />{t(($) => $.gitlab_permissions.squash)}</Label>
    <Label className="flex items-center gap-2"><Checkbox checked={permission.allow_remove_source_branch} disabled={disabled} onCheckedChange={(checked) => onChange({ ...permission, allow_remove_source_branch: checked === true })} />{t(($) => $.gitlab_permissions.remove_source_branch)}</Label>
    {onRemove ? <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={onRemove}>{t(($) => $.gitlab_permissions.remove)}</Button> : null}
  </div>;
}
