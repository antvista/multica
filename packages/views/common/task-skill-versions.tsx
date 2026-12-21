"use client";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useWorkspaceId } from "@multica/core/hooks";
import { taskSkillVersionsOptions } from "@multica/core/skills/versions";
import { Button } from "@multica/ui/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@multica/ui/components/ui/dialog";
import { useLocale, useT } from "../i18n";

export function TaskSkillVersionsButton({ taskId, active = false }: { taskId: string; active?: boolean }) {
  const { t } = useT("skills");
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button variant="ghost" size="xs" data-testid={`task-skill-versions-${taskId}`} />}>{t(($) => $.versions.task_title)}</DialogTrigger>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader><DialogTitle>{t(($) => $.versions.task_title)}</DialogTitle><DialogDescription>{t(($) => $.versions.prepared_hint)}</DialogDescription></DialogHeader>
        {open && <TaskSkillVersionsRecord taskId={taskId} active={active} />}
      </DialogContent>
    </Dialog>
  );
}

function TaskSkillVersionsRecord({ taskId, active }: { taskId: string; active: boolean }) {
  const { t } = useT("skills");
  const locale = useLocale();
  const wsId = useWorkspaceId();
  const record = useQuery({ ...taskSkillVersionsOptions(wsId, taskId), refetchInterval: active ? 3000 : false });
  return (
        <div className="max-h-[65vh] space-y-4 overflow-auto">
          {record.isPending ? <p role="status">{t(($) => $.versions.loading)}</p> : record.isError ? <div role="alert"><p className="text-body text-destructive">{record.error.message}</p><Button variant="outline" size="sm" onClick={() => void record.refetch()}>{t(($) => $.versions.retry)}</Button></div> : !record.data.supported || record.data.skills.length === 0 ? <p className="text-body text-muted-foreground">{t(($) => $.versions.unrecorded)}</p> : (
            <>
              <ul className="space-y-3">
                {record.data.skills.map((skill) => <li key={`${skill.source}:${skill.id}`} className="space-y-2 rounded-md border p-3">
                  <div className="flex flex-wrap items-center gap-2 text-body"><strong>{skill.name}</strong><span>{skill.version ? `v${skill.version}` : t(($) => $.versions.legacy)}</span><span className="ml-auto text-caption text-muted-foreground">{skill.status === "prepared" ? t(($) => $.versions.prepared) : skill.status === "selected" ? t(($) => $.versions.selected) : t(($) => $.versions.unverified)}</span></div>
                  <p className="break-all font-mono text-caption text-muted-foreground">{skill.content_hash}</p>
                  {skill.version_id && <p className="break-all font-mono text-micro text-muted-foreground">{skill.version_id}</p>}
                </li>)}
              </ul>
              {record.data.preparations.map((attempt) => <p key={`${attempt.attempt}:${attempt.dispatched_at}`} className="text-caption text-muted-foreground">{t(($) => $.versions.attempt, { attempt: attempt.attempt })} · {attempt.prepared_at ? new Date(attempt.prepared_at).toLocaleString(locale) : "—"}</p>)}
            </>
          )}
        </div>
  );
}
