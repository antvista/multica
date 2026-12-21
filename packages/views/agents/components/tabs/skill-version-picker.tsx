"use client";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { agentSkillVersionsOptions, skillVersionsOptions, usePinAgentSkillVersion } from "@multica/core/skills/versions";
import { useT } from "../../../i18n";

export function SkillVersionPicker({ wsId, agentId, skillId, skillName, canEdit }: { wsId: string; agentId: string; skillId: string; skillName: string; canEdit: boolean }) {
  const { t } = useT("skills");
  const versions = useQuery(skillVersionsOptions(wsId, skillId));
  const assignments = useQuery(agentSkillVersionsOptions(wsId, agentId));
  const pin = usePinAgentSkillVersion(wsId, agentId, skillId);
  const [error, setError] = useState("");
  const assigned = assignments.data?.find((entry) => entry.id === skillId);
  if (!versions.data?.versioning_enabled) return null;
  const current = assigned?.pinned_version_id ?? "";
  return (
    <div className="min-w-0 shrink-0 space-y-1">
      {canEdit ? (
        <select aria-label={t(($) => $.versions.binding, { name: skillName })} data-testid={`agent-skill-version-${skillId}`} value={current} disabled={pin.isPending || assignments.isPending || assignments.isError} className="max-w-52 rounded-md border bg-background px-2 py-1.5 text-caption focus-visible:outline-2 focus-visible:outline-ring" onChange={(event) => {
          const selected = event.target.value;
          setError("");
          void pin.mutateAsync(selected || null).catch((cause) => setError(cause instanceof Error ? cause.message : String(cause)));
        }}>
          <option value="">{t(($) => $.versions.follow)}</option>
          {versions.data.versions.map((version) => <option key={version.id} value={version.id}>{t(($) => $.versions.fixed, { version: version.version })}</option>)}
        </select>
      ) : <span className="text-caption text-muted-foreground">{current ? t(($) => $.versions.fixed, { version: assigned?.pinned_version ?? versions.data.versions.find((version) => version.id === current)?.version }) : t(($) => $.versions.follow)}</span>}
      {error && <p role="alert" className="max-w-52 text-caption text-destructive">{error}</p>}
    </div>
  );
}
