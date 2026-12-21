"use client";

import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { skillVersionsOptions, usePublishSkillVersion, useSelectPublishedSkillVersion } from "@multica/core/skills/versions";
import { Button } from "@multica/ui/components/ui/button";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@multica/ui/components/ui/alert-dialog";
import { useLocale, useT } from "../../i18n";

export function SkillVersionPanel({ wsId, skillId, draftUpdatedAt, canEdit, hasUnsavedChanges, saving = false }: {
  wsId: string; skillId: string; draftUpdatedAt: string; canEdit: boolean; hasUnsavedChanges: boolean; saving?: boolean;
}) {
  const { t } = useT("skills");
  const locale = useLocale();
  const listing = useQuery(skillVersionsOptions(wsId, skillId));
  const publish = usePublishSkillVersion(wsId, skillId);
  const rollback = useSelectPublishedSkillVersion(wsId, skillId);
  const request = useRef<{ request_id: string; expected_updated_at: string } | null>(null);
  const [confirm, setConfirm] = useState<"publish" | string | null>(null);
  const [error, setError] = useState("");
  const busy = publish.isPending || rollback.isPending;
  async function submit() {
    if (!canEdit || busy || confirm == null) return;
    setError("");
    try {
      if (confirm === "publish") {
        if (hasUnsavedChanges || saving || !draftUpdatedAt) return;
        if (!request.current || request.current.expected_updated_at !== draftUpdatedAt) {
          request.current = { request_id: crypto.randomUUID(), expected_updated_at: draftUpdatedAt };
        }
        await publish.mutateAsync(request.current);
        request.current = null;
      } else {
        await rollback.mutateAsync(confirm);
      }
      setConfirm(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }
  return (
    <section className="mt-8 space-y-4" data-testid="skill-version-history">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-title-sm font-medium">{t(($) => $.versions.title)}</h2>
        {canEdit && <Button size="sm" variant="outline" disabled={busy || saving || hasUnsavedChanges || !draftUpdatedAt || listing.isError} onClick={() => setConfirm("publish")} data-testid="skill-version-publish">{t(($) => $.versions.publish)}</Button>}
      </div>
      {hasUnsavedChanges && <p role="status" className="text-caption text-muted-foreground">{t(($) => $.versions.save_first)}</p>}
      {listing.isPending ? <p role="status">{t(($) => $.versions.loading)}</p> : listing.isError ? (
        <div role="alert" className="flex items-center gap-3 text-caption"><span>{listing.error.message}</span><Button variant="outline" size="sm" onClick={() => void listing.refetch()}>{t(($) => $.versions.retry)}</Button></div>
      ) : listing.data.versions.length === 0 ? <p className="text-body text-muted-foreground">{t(($) => $.versions.empty)}</p> : (
        <ol className="space-y-3">
          {listing.data.versions.map((version) => (
            <li key={version.id} className="rounded-lg border bg-card p-4" data-material-part="card">
              <div className="flex flex-wrap items-center gap-3">
                <strong className="text-body">{`v${version.version}`}</strong>
                {listing.data.published_version_id === version.id ? <span className="text-caption text-brand">{t(($) => $.versions.current)}</span> : canEdit && <Button variant="outline" size="xs" disabled={busy} onClick={() => setConfirm(version.id)}>{t(($) => $.versions.rollback)}</Button>}
                <time className="ml-auto text-caption text-muted-foreground" dateTime={version.published_at}>{new Date(version.published_at).toLocaleString(locale)}</time>
              </div>
              <dl className="mt-3 grid min-w-0 gap-2 text-caption">
                <div className="flex flex-wrap gap-2"><dt className="text-muted-foreground">{t(($) => $.versions.published_by)}</dt><dd className="break-all">{version.published_by ?? "—"}</dd></div>
                <div className="flex flex-wrap gap-2"><dt className="text-muted-foreground">{t(($) => $.versions.hash)}</dt><dd className="break-all font-mono">{version.content_hash}</dd></div>
                {version.source && <div><dt className="text-muted-foreground">{t(($) => $.versions.source)}</dt><dd className="break-all">{JSON.stringify(version.source)}</dd></div>}
              </dl>
              <details className="mt-3">
                <summary className="cursor-pointer rounded-sm text-body focus-visible:outline-2 focus-visible:outline-ring">{t(($) => $.versions.snapshot)}</summary>
                <pre className="mt-3 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-3 text-caption">{version.content}</pre>
                {version.files.map((file) => <details key={file.path} className="mt-2"><summary className="cursor-pointer break-all font-mono text-caption">{file.path}</summary><pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-3 text-caption">{file.content}</pre></details>)}
              </details>
            </li>
          ))}
        </ol>
      )}
      <AlertDialog open={confirm != null} onOpenChange={(open) => { if (!open && !busy) { setConfirm(null); setError(""); } }}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>{confirm === "publish" ? t(($) => $.versions.publish_confirm) : t(($) => $.versions.rollback_confirm)}</AlertDialogTitle><AlertDialogDescription>{confirm === "publish" ? t(($) => $.versions.publish_hint) : t(($) => $.versions.rollback_hint)}</AlertDialogDescription></AlertDialogHeader>
          {error && <p role="alert" className="text-body text-destructive">{error}</p>}
          <AlertDialogFooter><AlertDialogCancel disabled={busy}>{t(($) => $.versions.cancel)}</AlertDialogCancel><AlertDialogAction disabled={busy} aria-busy={busy} onClick={(event) => { event.preventDefault(); void submit(); }}>{confirm === "publish" ? t(($) => $.versions.publish) : t(($) => $.versions.rollback)}</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
