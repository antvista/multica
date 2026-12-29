"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useWorkspaceId } from "@multica/core/hooks";
import { agentListOptions } from "@multica/core/workspace/queries";
import { gitLabMergeRequestOptions, useGitLabMergeAction } from "@multica/core/vcs";
import { Button } from "@multica/ui/components/ui/button";
import { Label } from "@multica/ui/components/ui/label";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@multica/ui/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@multica/ui/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@multica/ui/components/ui/alert-dialog";
import { useT } from "../../i18n";

export function GitLabMergeDialog({ issueId, pullRequestId, onClose }: {
  issueId: string; pullRequestId: string; onClose: () => void;
}) {
  const { t } = useT("issues");
  const wsId = useWorkspaceId();
  const snapshot = useQuery(gitLabMergeRequestOptions(wsId, issueId, pullRequestId));
  const mr = snapshot.data;
  const agents = useQuery({ ...agentListOptions(wsId), enabled: !!wsId && mr?.can_authorize === true && mr.authorization_source !== "agent" });
  const agentItems = useMemo(() => (agents.data ?? []).filter((agent) => !agent.archived_at)
    .map((agent) => ({ value: agent.id, label: agent.name })), [agents.data]);
  const [agentId, setAgentId] = useState<string | null>(null);
  const [squash, setSquash] = useState(false);
  const [removeSourceBranch, setRemoveSourceBranch] = useState(false);
  const [confirmation, setConfirmation] = useState<"merge" | "authorize" | null>(null);
  const action = useGitLabMergeAction(wsId, issueId, pullRequestId);
  const fresh = !!mr && !snapshot.isFetching && !snapshot.isError;
  const canMerge = fresh && mr.can_merge === true && mr.state === "open" && !mr.draft && !mr.has_conflicts && mr.blocking_discussions_resolved;
  const canAuthorize = fresh && mr.can_authorize === true && mr.state === "open" && mr.authorization_source !== "agent";

  async function submit(kind: "merge" | "authorize" | "revoke") {
    if (!mr || action.isPending || !fresh) return;
    if (kind === "merge" && !canMerge) return;
    if (kind !== "merge" && !canAuthorize) return;
    if (kind === "authorize" && !agentItems.some((item) => item.value === agentId)) return;
    try {
      await action.mutateAsync(kind === "revoke" ? { kind } : {
        kind, options: { sha: mr.sha, squash, remove_source_branch: removeSourceBranch }, agentId: agentId ?? undefined,
      });
      setConfirmation(null);
      if (kind === "merge") onClose();
    } catch {
      setConfirmation(null);
    }
  }

  return <>
    <Dialog open onOpenChange={(open) => { if (!open && !action.isPending) onClose(); }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t(($) => $.gitlab_merge.title)}</DialogTitle>
        </DialogHeader>
        <div className="max-h-[60vh] min-w-0 space-y-4 overflow-y-auto">
          {snapshot.isFetching ? <p role="status">{t(($) => $.gitlab_merge.loading)}</p> : null}
          {snapshot.isError ? <div role="alert" className="space-y-2 text-caption text-destructive">
            <p>{snapshot.error.message}</p>
          </div> : null}
          {mr ? <>
            <p className="break-all text-label font-medium">{mr.project_path}!{mr.number} · {mr.title}</p>
            <dl className="space-y-2 text-caption [&_dd]:break-all">
              <div><dt className="text-muted-foreground">{t(($) => $.gitlab_merge.branches)}</dt><dd>{mr.source_branch} → {mr.target_branch}</dd></div>
              <div><dt className="text-muted-foreground">{t(($) => $.gitlab_merge.sha)}</dt><dd className="font-mono">{mr.sha}</dd></div>
              <div><dt className="text-muted-foreground">{t(($) => $.gitlab_merge.status)}</dt><dd>{mr.state} · {mr.detailed_merge_status}</dd></div>
              <div><dt className="text-muted-foreground">{t(($) => $.gitlab_merge.pipeline)}</dt><dd>{mr.pipeline_status ?? t(($) => $.gitlab_merge.no_pipeline)}</dd></div>
            </dl>
            {fresh && !canMerge ? <div role="status" className="space-y-1 text-caption text-muted-foreground">
              <p>{t(($) => $.gitlab_merge.unavailable)}</p>
              {mr.draft ? <p>{t(($) => $.gitlab_merge.draft)}</p> : null}
              {mr.has_conflicts ? <p>{t(($) => $.gitlab_merge.conflicts)}</p> : null}
              {!mr.blocking_discussions_resolved ? <p>{t(($) => $.gitlab_merge.discussions)}</p> : null}
            </div> : null}
            <div className="space-y-2">
              <Label className="flex items-center gap-2"><Checkbox checked={squash} onCheckedChange={(checked) => setSquash(checked === true)} disabled={!fresh || action.isPending || !!confirmation} />{t(($) => $.gitlab_merge.squash)}</Label>
              <Label className="flex items-center gap-2"><Checkbox checked={removeSourceBranch} onCheckedChange={(checked) => setRemoveSourceBranch(checked === true)} disabled={!fresh || action.isPending || !!confirmation} />{t(($) => $.gitlab_merge.remove_source_branch)}</Label>
            </div>
            {mr.authorization_source === "agent" ? <p className="text-caption text-muted-foreground">{t(($) => $.gitlab_merge.agent_permission)}</p> : null}
            {mr.authorization ? <div className="space-y-1 text-caption">
              <p className="break-all">{t(($) => $.gitlab_merge.authorized, { agent: agentItems.find((item) => item.value === mr.authorization?.agent_id)?.label ?? mr.authorization.agent_id, expires: mr.authorization.expires_at })}</p>
              <p className="break-all font-mono">{t(($) => $.gitlab_merge.sha)}: {mr.authorization.sha}</p>
              <p>{t(($) => $.gitlab_merge.authorization_options, { squash: String(mr.authorization.squash), remove: String(mr.authorization.remove_source_branch) })}</p>
              {canAuthorize ? <Button size="sm" variant="outline" disabled={action.isPending} onClick={() => void submit("revoke")}>{t(($) => $.gitlab_merge.revoke)}</Button> : null}
            </div> : null}
            {canAuthorize ? <div className="space-y-2">
              <Label htmlFor="gitlab-merge-agent">{t(($) => $.gitlab_merge.agent)}</Label>
              <Select items={agentItems} value={agentId} onValueChange={setAgentId}>
                <SelectTrigger id="gitlab-merge-agent" className="w-full" disabled={agents.isLoading || agents.isError || action.isPending || !!confirmation}><SelectValue placeholder={t(($) => $.gitlab_merge.select_agent)} /></SelectTrigger>
                <SelectContent>{agentItems.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
              </Select>
              {agents.isError ? <p role="alert" className="text-caption text-destructive">{agents.error.message}</p> : null}
              <p className="text-caption text-muted-foreground">{t(($) => $.gitlab_merge.authorization_hint)}</p>
              <Button variant="outline" size="sm" disabled={!agentItems.some((item) => item.value === agentId) || action.isPending} onClick={() => setConfirmation("authorize")}>{t(($) => $.gitlab_merge.authorize)}</Button>
            </div> : null}
          </> : null}
          {action.error ? <p role="alert" className="break-words text-caption text-destructive">{action.error.message}</p> : null}
        </div>
        <DialogFooter>
          <Button variant="outline" disabled={action.isPending} onClick={onClose}>{t(($) => $.gitlab_merge.cancel)}</Button>
          <Button variant="outline" disabled={action.isPending || snapshot.isFetching} onClick={() => { action.reset(); void snapshot.refetch(); }}>{t(($) => $.gitlab_merge.refresh)}</Button>
          <Button disabled={!canMerge || action.isPending} aria-busy={action.isPending || undefined} onClick={() => setConfirmation("merge")}>{t(($) => $.gitlab_merge.merge)}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <AlertDialog open={!!confirmation} onOpenChange={(open) => { if (!open && !action.isPending) setConfirmation(null); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{confirmation === "authorize" ? t(($) => $.gitlab_merge.authorize) : t(($) => $.gitlab_merge.merge)}</AlertDialogTitle>
          <AlertDialogDescription className="break-all">
            {confirmation === "authorize" ? <>{t(($) => $.gitlab_merge.agent)}: {agentItems.find((item) => item.value === agentId)?.label} · </> : null}
            {mr?.source_branch} → {mr?.target_branch} · {t(($) => $.gitlab_merge.confirm, { sha: mr?.sha ?? "", squash: String(squash), remove: String(removeSourceBranch) })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={action.isPending}>{t(($) => $.gitlab_merge.cancel)}</AlertDialogCancel>
          <AlertDialogAction disabled={action.isPending || !fresh || (confirmation === "merge" ? !canMerge : !canAuthorize)} onClick={(event) => { event.preventDefault(); if (confirmation) void submit(confirmation); }}>
            {t(($) => $.gitlab_merge.confirm_action)}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>;
}
