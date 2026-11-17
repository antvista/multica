"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuthStore } from "@multica/core/auth";
import { ApiError } from "@multica/core/api";
import { useWorkspaceId } from "@multica/core/hooks";
import { memberListOptions } from "@multica/core/workspace/queries";
import { issuePullRequestsOptions } from "@multica/core/github/queries";
import type { GitHubPullRequest } from "@multica/core/types";
import { issueEvidenceOptions, issueReviewDecisionsOptions, useCreateIssueEvidence, useCreateIssueReviewDecision } from "@multica/core/issues";
import type { CreateIssueEvidenceRequest, CreateIssueReviewDecisionRequest, Issue, IssueEvidence, IssueReviewConclusion, IssueReviewDecision } from "@multica/core/types";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { useT } from "../../i18n";
import { LoadingIndicator } from "../../common/loading-indicator";

const selectClass = "h-9 w-full rounded-md border border-input bg-background px-3 text-body focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function IssueReviewPanel({ issue, targetEvidenceId, targetRequestToken, scrollContainer }: { issue: Issue; targetEvidenceId?: string; targetRequestToken?: number; scrollContainer?: HTMLElement | null }) {
  const { t } = useT("issues");
  const [opened, setOpened] = useState(false);
  const details = useRef<HTMLDetailsElement>(null);
  useEffect(() => { if (targetEvidenceId && details.current) details.current.open = true; }, [targetEvidenceId, targetRequestToken]);
  return (
    <details ref={details} className="mt-6 rounded-lg border border-border" onToggle={(event) => { if (event.currentTarget.open) setOpened(true); }}>
      <summary className="cursor-pointer px-4 py-3 text-label font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{t(($) => $.review.title)}</summary>
      {(opened || targetEvidenceId) && <ReviewContent issue={issue} targetEvidenceId={targetEvidenceId} targetRequestToken={targetRequestToken} scrollContainer={scrollContainer} />}
    </details>
  );
}

function ReviewContent({ issue, targetEvidenceId, targetRequestToken, scrollContainer }: { issue: Issue; targetEvidenceId?: string; targetRequestToken?: number; scrollContainer?: HTMLElement | null }) {
  const { t } = useT("issues");
  const wsId = useWorkspaceId();
  const evidenceQuery = useQuery(issueEvidenceOptions(wsId, issue.id));
  const decisionQuery = useQuery(issueReviewDecisionsOptions(wsId, issue.id));
  const membersQuery = useQuery(memberListOptions(wsId));
  const prQuery = useQuery({ ...issuePullRequestsOptions(issue.id), staleTime: 0 });
  const prs = prQuery.data?.pull_requests ?? [];
  const evidence = evidenceQuery.data?.evidence ?? [];
  const decisions = decisionQuery.data?.decisions ?? [];
  const loading = evidenceQuery.isPending || decisionQuery.isPending;
  const failed = evidenceQuery.isError || decisionQuery.isError;
  const revisionValid = Number.isSafeInteger(issue.revision) && issue.revision! >= 0;
  const landed = useRef<string | null>(null);
  const target = evidence.find((entry) => entry.id === targetEvidenceId);
  useEffect(() => {
    if (!target) return;
    const key = `${target.id}:${targetRequestToken ?? 0}`;
    if (landed.current === key) return;
    const element = document.getElementById(`evidence-${target.id}`);
    if (!element || (scrollContainer && !scrollContainer.contains(element))) return;
    landed.current = key;
    element.focus({ preventScroll: true });
    if (scrollContainer) {
      scrollContainer.scrollTop += element.getBoundingClientRect().top - scrollContainer.getBoundingClientRect().top - 24;
    }
  }, [target, targetRequestToken, scrollContainer]);
  const retry = () => { void evidenceQuery.refetch(); void decisionQuery.refetch(); void membersQuery.refetch(); };
  return (
    <div className="space-y-4 border-t border-border p-4">
      {loading && !failed && <LoadingIndicator />}
      {failed && <div role="alert" className="flex flex-wrap items-center gap-3 text-body"><p>{t(($) => $.review.failed)}</p><Button variant="outline" size="sm" disabled={evidenceQuery.isFetching || decisionQuery.isFetching} onClick={retry}>{t(($) => $.review.retry)}</Button></div>}
      {prQuery.isError && <div role="alert" className="flex flex-wrap items-center gap-3 text-body"><p>{t(($) => $.review.pr_unavailable)}</p><Button variant="outline" size="sm" disabled={prQuery.isFetching} onClick={() => { void prQuery.refetch(); }}>{t(($) => $.review.retry)}</Button></div>}
      {!revisionValid && <p className="text-body text-muted-foreground">{t(($) => $.review.refresh)}</p>}
      {!loading && !failed && evidence.length === 0 && <p className="text-body text-muted-foreground">{t(($) => $.review.empty)}</p>}
      {evidence.map((entry) => {
        const superseded = evidence.some((other) => other.reference === entry.reference && other.sequence > entry.sequence);
        const pr = prs.find((candidate) => candidate.html_url === entry.reference && candidate.workspace_id === wsId && (candidate.provider ?? "github") === "github");
        const prStale = entry.kind === "pull_request" && (!prQuery.isSuccess || !pr || !isReviewablePR(pr) || pr.head_sha !== entry.version || !entry.target_branch || pr.base_ref !== entry.target_branch);
        return <EvidenceCard key={entry.id} issue={issue} evidence={entry} decision={decisions.find((decision) => decision.evidence_id === entry.id)} stale={!revisionValid || superseded || entry.issue_revision !== issue.revision || prStale} disabled={failed || loading} />;
      })}
      {membersQuery.data && (
        <fieldset disabled={loading || failed || !revisionValid || membersQuery.isError}>
          <EvidenceForm key={issue.id} issue={issue} members={membersQuery.data} prs={prs} prReady={prQuery.isSuccess} />
        </fieldset>
      )}
      {membersQuery.isError && <div role="alert"><Button variant="outline" size="sm" onClick={() => { void membersQuery.refetch(); }}>{t(($) => $.review.retry)}</Button></div>}
    </div>
  );
}

function SubmissionError({ error }: { error: Error | null }) {
  const { t } = useT("issues");
  if (!error) return null;
  return <p role="alert" className="text-body text-destructive">{error instanceof ApiError && error.status === 409 ? t(($) => $.review.conflict) : t(($) => $.review.save_failed)}</p>;
}

function isReviewablePR(pr: GitHubPullRequest): boolean {
  return (pr.provider ?? "github") === "github" && (pr.state === "open" || pr.state === "draft") && Boolean(pr.head_sha && pr.base_ref);
}

function EvidenceForm({ issue, members, prs, prReady }: { issue: Issue; members: { user_id: string; name: string }[]; prs: GitHubPullRequest[]; prReady: boolean }) {
  const { t } = useT("issues");
  const wsId = useWorkspaceId();
  const user = useAuthStore((state) => state.user);
  const id = useId();
  const create = useCreateIssueEvidence(wsId, issue.id);
  const [fields, setFields] = useState({ reference: "", version: "", target_branch: "", kind: "test_report", source: "", reviewer_id: members.some((member) => member.user_id === user?.id) ? user!.id : members[0]?.user_id ?? "" });
  const [selectedPR, setSelectedPR] = useState("");
  const candidates = prs.filter((pr) => pr.workspace_id === wsId && isReviewablePR(pr));
  const selected = candidates.find((pr) => pr.id === selectedPR);
  const bindingInvalid = Boolean(selectedPR) && (!prReady || !selected || selected.head_sha !== fields.version || selected.html_url !== fields.reference || selected.base_ref !== fields.target_branch);
  const savedRequest = useRef<{ signature: string; input: CreateIssueEvidenceRequest } | null>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (bindingInvalid || create.isPending || !Number.isSafeInteger(issue.revision)) return;
    const payload = { ...fields, reference: fields.reference.trim(), source: fields.source.trim(), version: fields.version.trim(), kind: fields.kind.trim(), issue_revision: issue.revision! };
    if (!payload.reference || !payload.source || !payload.version || !payload.kind || !members.some((member) => member.user_id === payload.reviewer_id)) return;
    const signature = JSON.stringify(payload);
    if (savedRequest.current?.signature !== signature) savedRequest.current = { signature, input: { ...payload, collected_at: new Date().toISOString(), client_request_id: crypto.randomUUID() } };
    create.mutate(savedRequest.current.input, { onSuccess: () => { savedRequest.current = null; setSelectedPR(""); setFields((current) => ({ ...current, kind: "test_report", reference: "", version: "", source: "", target_branch: "" })); } });
  };
  const labels = { reference: t(($) => $.review.reference), version: t(($) => $.review.version), kind: t(($) => $.review.kind), source: t(($) => $.review.source) };
  return (
    <form onSubmit={submit} className="space-y-3 rounded-lg bg-muted/30 p-3">
      <label htmlFor={`${id}-pr`} className="block space-y-1 text-label"><span>{t(($) => $.review.pull_request)}</span><select id={`${id}-pr`} className={selectClass} value={selectedPR} disabled={create.isPending || !prReady} onChange={(event) => {
        const pr = candidates.find((candidate) => candidate.id === event.target.value);
        setSelectedPR(event.target.value);
        setFields((current) => ({ ...current, kind: pr ? "pull_request" : "test_report", source: pr ? "github" : "", reference: pr?.html_url ?? "", version: pr?.head_sha ?? "", target_branch: pr?.base_ref ?? "" }));
      }}><option value="">{t(($) => $.review.manual)}</option>{candidates.map((pr) => <option key={pr.id} value={pr.id}>{pr.repo_owner}/{pr.repo_name} #{pr.number} · {pr.head_sha?.slice(0, 12)} → {pr.base_ref}</option>)}</select></label>
      {bindingInvalid && <p role="alert" className="text-body text-destructive">{t(($) => $.review.pr_unavailable)}</p>}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {(Object.keys(labels) as (keyof typeof labels)[]).map((field) => <label key={field} htmlFor={`${id}-${field}`} className="space-y-1 text-label"><span>{labels[field]}</span><Input id={`${id}-${field}`} required maxLength={field === "reference" ? 2048 : field === "version" ? 256 : field === "kind" ? 64 : 128} readOnly={Boolean(selectedPR)} disabled={create.isPending} value={fields[field]} onChange={(event) => setFields((current) => ({ ...current, [field]: event.target.value }))} /></label>)}
        <label htmlFor={`${id}-reviewer`} className="space-y-1 text-label"><span>{t(($) => $.review.reviewer)}</span><select id={`${id}-reviewer`} className={selectClass} required disabled={create.isPending} value={fields.reviewer_id} onChange={(event) => setFields((current) => ({ ...current, reviewer_id: event.target.value }))}>{members.map((member) => <option key={member.user_id} value={member.user_id}>{member.name}</option>)}</select></label>
      </div>
      <SubmissionError error={create.error} />
      <Button type="submit" variant="outline" size="sm" disabled={bindingInvalid || create.isPending || members.length === 0} aria-busy={create.isPending}>{create.isPending ? t(($) => $.review.pending) : t(($) => $.review.add)}</Button>
    </form>
  );
}

function safeReference(value: string): string | undefined {
  try { const url = new URL(value); return url.protocol === "https:" || url.protocol === "http:" ? value : undefined; } catch { return undefined; }
}

function EvidenceCard({ issue, evidence, decision, stale, disabled }: { issue: Issue; evidence: IssueEvidence; decision?: IssueReviewDecision; stale: boolean; disabled: boolean }) {
  const { t } = useT("issues");
  const user = useAuthStore((state) => state.user);
  const link = safeReference(evidence.reference);
  const conclusionLabel = (conclusion: IssueReviewDecision["conclusion"]) => {
    switch (conclusion) {
      case "confirmed": return t(($) => $.review.confirmed);
      case "partially_confirmed": return t(($) => $.review.partially_confirmed);
      case "evidence_insufficient": return t(($) => $.review.evidence_insufficient);
      default: return t(($) => $.review.unknown);
    }
  };
  return (
    <article id={`evidence-${evidence.id}`} tabIndex={-1} className="scroll-mt-4 space-y-3 rounded-lg border border-border p-3 focus:outline-none focus:ring-2 focus:ring-ring">
      <div className="flex flex-wrap items-center justify-between gap-2 text-label"><span>{evidence.kind} · {evidence.source}</span><span className="rounded bg-muted px-2 py-1 font-mono text-caption">{evidence.version}{evidence.target_branch ? ` → ${evidence.target_branch}` : ""}</span></div>
      <p className="break-all text-body">{link ? <a className="text-primary underline underline-offset-4" href={link} target="_blank" rel="noopener noreferrer">{evidence.reference}</a> : evidence.reference}</p>
      <p className="text-caption text-muted-foreground">{evidence.collected_at}</p>
      {decision && <div className="space-y-1 border-t border-border pt-2"><p className="text-label font-medium">{conclusionLabel(decision.conclusion)}</p><p className="whitespace-pre-wrap break-words text-body">{decision.reason}</p></div>}
      {stale && <p className="text-caption text-muted-foreground">{t(($) => $.review.stale)}</p>}
      {!decision && !stale && (evidence.reviewer_id === user?.id ? <DecisionForm issue={issue} evidence={evidence} disabled={disabled} /> : <p className="text-caption text-muted-foreground">{t(($) => $.review.restricted)}</p>)}
    </article>
  );
}

function DecisionForm({ issue, evidence, disabled }: { issue: Issue; evidence: IssueEvidence; disabled: boolean }) {
  const { t } = useT("issues");
  const wsId = useWorkspaceId();
  const id = useId();
  const create = useCreateIssueReviewDecision(wsId, issue.id);
  const [conclusion, setConclusion] = useState<IssueReviewConclusion>("evidence_insufficient");
  const [reason, setReason] = useState("");
  const savedRequest = useRef<{ signature: string; input: CreateIssueReviewDecisionRequest } | null>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (disabled || create.isPending || !reason.trim()) return;
    const payload = { evidence_id: evidence.id, issue_revision: evidence.issue_revision, version: evidence.version, conclusion, reason: reason.trim() };
    const signature = JSON.stringify(payload);
    if (savedRequest.current?.signature !== signature) savedRequest.current = { signature, input: { ...payload, client_request_id: crypto.randomUUID() } };
    create.mutate(savedRequest.current.input);
  };
  return (
    <form className="space-y-3 border-t border-border pt-3" onSubmit={submit}>
      <label htmlFor={`${id}-conclusion`} className="block space-y-1 text-label"><span>{t(($) => $.review.conclusion)}</span><select id={`${id}-conclusion`} className={selectClass} value={conclusion} disabled={disabled || create.isPending} onChange={(event) => setConclusion(event.target.value as IssueReviewConclusion)}><option value="evidence_insufficient">{t(($) => $.review.evidence_insufficient)}</option><option value="partially_confirmed">{t(($) => $.review.partially_confirmed)}</option><option value="confirmed">{t(($) => $.review.confirmed)}</option></select></label>
      <label htmlFor={`${id}-reason`} className="block space-y-1 text-label"><span>{t(($) => $.review.reason)}</span><Textarea id={`${id}-reason`} required maxLength={4000} rows={3} disabled={disabled || create.isPending} value={reason} onChange={(event) => setReason(event.target.value)} /></label>
      <SubmissionError error={create.error} />
      <Button type="submit" size="sm" disabled={disabled || create.isPending || !reason.trim()} aria-busy={create.isPending}>{create.isPending ? t(($) => $.review.pending) : t(($) => $.review.submit)}</Button>
    </form>
  );
}
