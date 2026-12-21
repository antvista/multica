"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { inspectTeamSuggestion, useConstructionConfirmation, type TeamSuggestion, type TeamSuggestionIssueCode, type SquadConstructionOptions, type SquadConstructionConfirmation, type SquadConstructionReceipt } from "@multica/core/squads";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { useLocale, useT } from "../i18n";

type Role = TeamSuggestion["roles"][number];
type NewAgent = Extract<Role["agent"], { kind: "new_agent" }>;
const selectClass = "h-9 w-full rounded-md border border-input bg-background px-3 text-body";
const lines = (value: string) => value.split("\n").map((line) => line.trim()).filter(Boolean);

export function SquadConstructionPanel({ workspaceId, userId, active, initialName = "", initialDescription = "", onApply, onBuilt }: {
  workspaceId: string; userId: string | null; active: boolean; initialName?: string; initialDescription?: string; onApply: (draft: TeamSuggestion, description: string) => void;
  onBuilt: (receipt: SquadConstructionReceipt) => void;
}) {
  const { t } = useT("modals");
  const locale = useLocale();
  const id = useId();
  const [name, setName] = useState(initialName);
  const [description, setDescription] = useState(initialDescription);
  const [objective, setObjective] = useState("");
  const [constraints, setConstraints] = useState("");
  const [template, setTemplate] = useState<"delivery" | "data" | "general">("delivery");
  const [scopeKey, setScopeKey] = useState("");
  const [draft, setDraft] = useState<TeamSuggestion | null>(null);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [replaceRequested, setReplaceRequested] = useState(false);
  const [method, setMethod] = useState<"template" | "model">("template");
  const [acknowledged, setAcknowledged] = useState(false);
  const [deliverables, setDeliverables] = useState("");
  const [baseline, setBaseline] = useState<TeamSuggestion | null>(null);
  const [review, setReview] = useState<SquadConstructionConfirmation | null>(null);
  const [allowNewRequest, setAllowNewRequest] = useState(false);
  const confirmation = useConstructionConfirmation({ workspaceId, userId, active, scopeKey, onBuilt });
  const locked = pending || confirmation.pending;
  const generationBusy = useRef(false);
  const generation = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const newAgents = useRef(new Map<string, NewAgent>());
  const context = useRef({ active, workspaceId, userId });
  context.current = { active, workspaceId, userId };
  const options = useQuery({
    queryKey: ["squads", workspaceId, "construction-options", userId],
    queryFn: ({ signal }) => api.getSquadConstructionOptions(workspaceId, signal),
    enabled: active && Boolean(userId), retry: false, staleTime: 0,
  });
  const scope = options.data?.scopes.find((candidate) => `${candidate.kind}:${candidate.id}` === scopeKey);
  const candidates = options.data;
  useEffect(() => { setAcknowledged(false); }, [candidates?.ai?.model, scopeKey, workspaceId, userId]);
  const inspection = draft ? inspectTeamSuggestion(draft, {
    workspace_id: workspaceId, agents: candidates?.agents ?? [], members: candidates?.members ?? [], runtimes: candidates?.runtimes ?? [], skill_ids: [],
  }) : null;

  const invalidateGeneration = useCallback(() => { generation.current++; controller.current?.abort(); generationBusy.current = false; }, []);
  useEffect(() => { setReview(null); setAllowNewRequest(false); }, [draft, description, scopeKey, workspaceId, userId, active]);
  useEffect(() => {
    if (!active) { invalidateGeneration(); setPending(false); }
    return invalidateGeneration;
  }, [active, workspaceId, userId, invalidateGeneration]);

  const current = (token: number) => generation.current === token && context.current.active && context.current.workspaceId === workspaceId && context.current.userId === userId;
  const generate = async () => {
    if (!active || !userId || !scope || !options.isSuccess || generationBusy.current || locked || !name.trim() || !objective.trim()) return;
    if (method === "model" && (!acknowledged || !candidates?.ai?.available || !candidates.ai.model)) return;
    generationBusy.current = true;
    const token = ++generation.current;
    controller.current?.abort();
    const abort = new AbortController(); controller.current = abort;
    setPending(true); setFailed(false); setReplaceRequested(false);
    try {
      const response = await api.suggestSquadConstruction({ workspace_id: workspaceId, scope: { kind: scope.kind, id: scope.id }, name: name.trim(), objective: objective.trim(), constraints: lines(constraints), deliverables: lines(deliverables), template, locale, method, ...(method === "model" ? { model: candidates?.ai?.model, acknowledged: true } : {}) }, abort.signal);
      if (!current(token)) return;
      const result: TeamSuggestion = method === "model" ? { ...response, roles: response.roles.map((role) => {
        if (role.agent.kind !== "new_agent") return role;
        const { runtime_id: _runtime, model: _model, ...agent } = role.agent;
        return { ...role, agent: { ...agent, skill_ids: [] } };
      }) } : response;
      if (result.workspace_id !== workspaceId || result.source !== method) throw new Error("Invalid construction context");
      newAgents.current.clear();
      for (const role of result.roles) if (role.agent.kind === "new_agent") newAgents.current.set(role.id, role.agent);
      setDraft(result); setBaseline(result);
    } catch {
      if (current(token) && !abort.signal.aborted) setFailed(true);
    } finally {
      if (current(token)) { setPending(false); generationBusy.current = false; }
    }
  };
  const updateRole = (roleId: string, change: (role: Role) => Role) => setDraft((value) => value && ({ ...value, roles: value.roles.map((role) => role.id === roleId ? change(role) : role) }));
  const selectSource = (roleId: string, value: string) => updateRole(roleId, (role) => {
    if (role.agent.kind === "new_agent") newAgents.current.set(role.id, role.agent);
    if (value.startsWith("agent:")) return { ...role, agent: { kind: "existing_agent", agent_id: value.slice(6) } };
    if (value.startsWith("member:")) return { ...role, agent: { kind: "member", member_id: value.slice(7) } };
    return { ...role, agent: newAgents.current.get(role.id) ?? { kind: "new_agent", name: role.title, description: role.responsibility, instructions: role.responsibility, skill_ids: [] } };
  });
  const issueText = (code: TeamSuggestionIssueCode) => {
    if (code === "runtime_required") return t(($) => $.squad_construction.requires_runtime);
    if (code === "agent_unavailable" || code === "member_unavailable" || code === "duplicate_member") return t(($) => $.squad_construction.unavailable_candidate);
    if (code === "runtime_unavailable" || code === "model_unavailable" || code === "skill_unavailable" || code === "duplicate_skill") return t(($) => $.squad_construction.unavailable_config);
    if (code === "workspace_mismatch") return t(($) => $.squad_construction.scope_changed);
    return t(($) => $.squad_construction.invalid_plan);
  };
  const canGenerate = active && Boolean(userId && scope && name.trim() && objective.trim()) && options.isSuccess && !locked &&
    (method === "template" || Boolean(acknowledged && candidates?.ai?.available && candidates.ai.model));
  const canBuild = active && Boolean(userId && scope && draft && inspection?.can_build_team) && options.isSuccess && !locked && [...description].length <= 255 && draft?.roles.every((role) => role.agent.kind !== "new_agent" || [...role.agent.description].length <= 255);
  const canApply = canBuild && draft?.roles.every((role) => role.agent.kind !== "new_agent");
  const reviewBatch = () => {
    if (!canBuild || !draft || !scope) return;
    const next = { scope: { kind: scope.kind, id: scope.id }, suggestion: structuredClone(draft), ...(description.trim() ? { description: description.trim() } : {}) };
    const existing = confirmation.requests.find(({ client_request_id: _id, ...payload }) => JSON.stringify(payload) === JSON.stringify(next));
    setReview(existing ?? { client_request_id: crypto.randomUUID(), ...next });
  };
  const restore = (request: SquadConstructionConfirmation) => {
    if (locked) return;
    setScopeKey(`${request.scope.kind}:${request.scope.id}`);
    setName(request.suggestion.name); setObjective(request.suggestion.objective);
    setConstraints(request.suggestion.constraints.join("\n")); setDeliverables(request.suggestion.deliverables.join("\n"));
    setDescription(request.description ?? ""); setDraft(structuredClone(request.suggestion)); setBaseline(null);
  };

  return <div className="space-y-4">
    <p className="text-body text-muted-foreground">{t(($) => $.squad_construction.intro)}</p>
    <ConstructionRecovery confirmation={confirmation} disabled={locked || !active} onRestore={restore} />
    {options.isError && <div role="alert"><p>{t(($) => $.squad_construction.options_failed)}</p><Button variant="outline" size="sm" onClick={() => void options.refetch()}>{t(($) => $.squad_construction.retry)}</Button></div>}
    {options.isSuccess && candidates?.scopes.length === 0 && <p role="alert" className="text-body">{t(($) => $.squad_construction.no_scope)}</p>}
    <label htmlFor={`${id}-scope`} className="block space-y-1 text-label"><span>{t(($) => $.squad_construction.scope)}</span><select id={`${id}-scope`} className={selectClass} value={scopeKey} onChange={(event) => {
      invalidateGeneration(); setPending(false); setDraft(null); setBaseline(null); setReplaceRequested(false); setFailed(false); newAgents.current.clear(); setScopeKey(event.target.value);
    }}><option value="">{t(($) => $.squad_construction.scope_placeholder)}</option>{candidates?.scopes.map((candidate) => <option key={`${candidate.kind}:${candidate.id}`} value={`${candidate.kind}:${candidate.id}`}>{candidate.name}</option>)}</select></label>
    <label htmlFor={`${id}-name`} className="block space-y-1 text-label"><span>{t(($) => $.squad_construction.name)}</span><Input id={`${id}-name`} value={name} maxLength={200} disabled={locked} onChange={(event) => { setName(event.target.value); setDraft((value) => value && ({ ...value, name: event.target.value })); }} /></label>
    <label htmlFor={`${id}-description`} className="block space-y-1 text-label"><span>{t(($) => $.create_squad.description_label)}</span><Input id={`${id}-description`} value={description} maxLength={255} disabled={locked} onChange={(event) => setDescription(event.target.value)} /></label>
    <label htmlFor={`${id}-objective`} className="block space-y-1 text-label"><span>{t(($) => $.squad_construction.objective)}</span><Textarea id={`${id}-objective`} value={objective} maxLength={4096} disabled={locked} onChange={(event) => { setObjective(event.target.value); setDraft((value) => value && ({ ...value, objective: event.target.value })); }} /></label>
    <label htmlFor={`${id}-constraints`} className="block space-y-1 text-label"><span>{t(($) => $.squad_construction.constraints)}</span><Textarea id={`${id}-constraints`} value={constraints} maxLength={81920} disabled={locked} onChange={(event) => { setConstraints(event.target.value); setDraft((value) => value && ({ ...value, constraints: lines(event.target.value) })); }} /></label>
    <label htmlFor={`${id}-inputs-deliverables`} className="block space-y-1 text-label"><span>{t(($) => $.squad_construction.input_deliverables)}</span><Textarea id={`${id}-inputs-deliverables`} value={deliverables} disabled={locked} onChange={(event) => { setDeliverables(event.target.value); setDraft((value) => value && ({ ...value, deliverables: lines(event.target.value) })); }} /></label>
    <label htmlFor={`${id}-method`} className="block space-y-1 text-label"><span>{t(($) => $.squad_construction.method)}</span><select id={`${id}-method`} className={selectClass} value={method} disabled={locked} onChange={(event) => { setMethod(event.target.value === "model" ? "model" : "template"); setAcknowledged(false); }}><option value="template">{t(($) => $.squad_construction.template_mode)}</option><option value="model" disabled={!candidates?.ai?.available || !candidates.ai.model}>{t(($) => $.squad_construction.model_mode)}</option></select></label>
    {method === "model" && <div className="space-y-2"><p className="text-caption">{t(($) => $.squad_construction.model_mode)}: {candidates?.ai?.model}</p><label className="flex items-start gap-2 text-body"><input type="checkbox" checked={acknowledged} disabled={locked} onChange={(event) => setAcknowledged(event.target.checked)} /><span>{t(($) => $.squad_construction.fee)}</span></label></div>}
    <label htmlFor={`${id}-template`} className="block space-y-1 text-label"><span>{t(($) => $.squad_construction.template)}</span><select id={`${id}-template`} className={selectClass} value={template} disabled={locked} onChange={(event) => { const value = event.target.value; if (value === "delivery" || value === "data" || value === "general") setTemplate(value); }}><option value="delivery">{t(($) => $.squad_construction.delivery)}</option><option value="data">{t(($) => $.squad_construction.data)}</option><option value="general">{t(($) => $.squad_construction.general)}</option></select></label>
    <Button variant="outline" size="sm" disabled={!canGenerate} onClick={() => { if (draft) setReplaceRequested(true); else void generate(); }}>{pending ? t(($) => $.squad_construction.generating) : method === "model" ? t(($) => $.squad_construction.generate_model) : t(($) => $.squad_construction.generate)}</Button>
    {replaceRequested && <div className="space-y-2 rounded-md border p-3"><p className="text-body">{t(($) => $.squad_construction.replace_notice)}</p><Button size="sm" disabled={!canGenerate} onClick={() => void generate()}>{t(($) => $.squad_construction.replace)}</Button><Button variant="ghost" size="sm" onClick={() => setReplaceRequested(false)}>{t(($) => $.squad_construction.keep)}</Button></div>}
    {failed && <p role="alert" className="text-body text-destructive">{t(($) => $.squad_construction.failed)}</p>}
    {draft && <fieldset disabled={locked} className="space-y-4">
      <p className="text-caption">{draft.source === "model" ? t(($) => $.squad_construction.model_mode) : t(($) => $.squad_construction.template_mode)}</p>
      <label htmlFor={`${id}-leader`} className="block space-y-1 text-label"><span>{t(($) => $.squad_construction.leader)}</span><select id={`${id}-leader`} className={selectClass} value={draft.leader_role_id} onChange={(event) => setDraft({ ...draft, leader_role_id: event.target.value })}><option value="">{t(($) => $.squad_construction.scope_placeholder)}</option>{draft.roles.filter((role) => role.agent.kind !== "member").map((role) => <option key={role.id} value={role.id}>{role.title}</option>)}</select></label>
      {draft.roles.map((role) => <div key={role.id} className="space-y-3 rounded-lg border border-border p-3">
        <RoleEditor role={role} candidates={candidates} onChange={(change) => updateRole(role.id, change)} onSourceChange={(value) => selectSource(role.id, value)} />
        <Button variant="ghost" size="sm" onClick={() => setDraft({ ...draft, roles: draft.roles.filter((other) => other.id !== role.id).map((other) => ({ ...other, collaborates_with: other.collaborates_with.filter((target) => target !== role.id) })) })}>{t(($) => $.squad_construction.remove_role)}</Button>
      </div>)}
      <Button variant="outline" size="sm" disabled={draft.roles.length >= 12} onClick={() => {
        const roleId = crypto.randomUUID();
        setDraft({ ...draft, roles: [...draft.roles, { id: roleId, title: t(($) => $.squad_construction.new_agent), responsibility: "", reason: "", deliverables: [], acceptance: [], collaborates_with: [], agent: { kind: "new_agent", name: "", description: "", instructions: "", skill_ids: [] } }] });
      }}>{t(($) => $.squad_construction.add_role)}</Button>
      {inspection?.issues.map((issue, index) => <p key={`${issue.code}:${issue.role_id}:${index}`} className="text-caption text-muted-foreground"><span>{draft.roles.find((role) => role.id === issue.role_id)?.title}: </span><span>{issueText(issue.code)}</span></p>)}
      <Button size="sm" disabled={!canBuild} onClick={reviewBatch}>{t(($) => $.squad_construction.review)}</Button>
      <Button variant="outline" size="sm" disabled={!canApply} onClick={() => { if (canApply && draft) onApply(draft, description); }}>{t(($) => $.squad_construction.apply)}</Button>
    </fieldset>}
    {review && <section className="space-y-3 rounded-lg border p-3" aria-label={t(($) => $.squad_construction.review)}>
      <h3 className="text-label">{t(($) => $.squad_construction.review)}</h3>
      <p className="text-body">{t(($) => $.squad_construction.build_notice)}</p>
      <ReviewBatch request={review} baseline={baseline} candidates={candidates} />
      {confirmation.requests.length > 0 && !allowNewRequest && !confirmation.requests.some((request) => request.client_request_id === review.client_request_id)
        ? <div className="space-y-2">
          <p>{t(($) => $.squad_construction.previous_notice)}</p>
          <Button variant="outline" size="sm" disabled={locked} onClick={() => setAllowNewRequest(true)}>
            {t(($) => $.squad_construction.new_request)}
          </Button>
        </div>
        : <Button size="sm" disabled={!canBuild} aria-busy={confirmation.pending} onClick={() => void confirmation.confirm(review)}>
          {t(($) => $.squad_construction.confirm)}
        </Button>}
      <Button variant="ghost" size="sm" disabled={locked} onClick={() => setReview(null)}>{t(($) => $.squad_construction.edit)}</Button>
    </section>}
  </div>;
}

function ConstructionRecovery({ confirmation, disabled, onRestore }: {
  confirmation: ReturnType<typeof useConstructionConfirmation>;
  disabled: boolean;
  onRestore: (request: SquadConstructionConfirmation) => void;
}) {
  const { t } = useT("modals");
  return <>
    {confirmation.storageFailed && <p role="alert">{t(($) => $.squad_construction.storage_failed)}</p>}
    {confirmation.status === "failed" && <p role="alert">{t(($) => $.squad_construction.build_failed)}</p>}
    {confirmation.status === "cancelled" && <p role="status">{t(($) => $.squad_construction.cancel_notice)}</p>}
    {confirmation.pending && <div role="status" className="space-y-2">
      <p>{t(($) => $.squad_construction.pending)}</p>
      <Button variant="outline" size="sm" onClick={confirmation.cancel}>
        {t(($) => $.squad_construction.cancel)}
      </Button>
    </div>}
    {confirmation.requests.length > 0 && <section className="space-y-2 rounded-md border p-3" aria-label={t(($) => $.squad_construction.recover)}>
      <p>{t(($) => $.squad_construction.previous_notice)}</p>
      {confirmation.requests.map((request) => <div key={request.client_request_id} className="space-y-2">
        <p className="break-all text-caption">{request.suggestion.name} · {request.client_request_id}</p>
        <Button variant="outline" size="sm" disabled={disabled} onClick={() => void confirmation.recover(request)}>
          {t(($) => $.squad_construction.recover)}
        </Button>
        <Button variant="outline" size="sm" disabled={disabled} onClick={() => void confirmation.confirm(request)}>
          {t(($) => $.squad_construction.retry_same)}
        </Button>
        <Button variant="ghost" size="sm" disabled={disabled} onClick={() => onRestore(request)}>
          {t(($) => $.squad_construction.restore)}
        </Button>
      </div>)}
    </section>}
  </>;
}

function flattenInputs(value: unknown, path = ""): Record<string, string> {
  if (value !== null && typeof value === "object") {
    return Object.assign({}, ...Object.entries(value).map(([key, child]) => flattenInputs(child, path ? `${path}.${key}` : key)));
  }
  return { [path]: String(value) };
}

function ReviewBatch({ request, baseline, candidates }: { request: SquadConstructionConfirmation; baseline: TeamSuggestion | null; candidates?: SquadConstructionOptions }) {
  const { t } = useT("modals");
  const suggestion = request.suggestion;
  const previous = flattenInputs(baseline ?? {});
  const final = flattenInputs(suggestion);
  const changes = [...new Set([...Object.keys(previous), ...Object.keys(final)])].filter((path) => previous[path] !== final[path]);
  const sourceName = (role: Role) => role.agent.kind === "existing_agent"
    ? candidates?.agents.find((agent) => role.agent.kind === "existing_agent" && agent.id === role.agent.agent_id)?.name
    : role.agent.kind === "member"
      ? candidates?.members.find((member) => role.agent.kind === "member" && member.id === role.agent.member_id)?.name
      : role.agent.name;
  return <div className="space-y-3 text-body">
    <p>{t(($) => $.squad_construction.scope)}: {request.scope.kind} / {request.scope.id}</p>
    <p>{t(($) => $.squad_construction.name)}: {suggestion.name}</p>
    <p className="whitespace-pre-wrap break-words">{t(($) => $.create_squad.description_label)}: {request.description ?? "—"}</p>
    <p className="whitespace-pre-wrap break-words">{t(($) => $.squad_construction.objective)}: {suggestion.objective}</p>
    <p>{t(($) => $.squad_construction.constraints)}: {suggestion.constraints.join("; ")}</p>
    <p>{t(($) => $.squad_construction.input_deliverables)}: {suggestion.deliverables.join("; ")}</p>
    <p>{t(($) => $.squad_construction.leader)}: {suggestion.roles.find((role) => role.id === suggestion.leader_role_id)?.title}</p>
    {suggestion.roles.map((role) => <div key={role.id} className="space-y-1 rounded-md border p-2">
      <p className="font-medium">{role.title} · {sourceName(role)} · {role.agent.kind === "new_agent" ? t(($) => $.squad_construction.new_agent) : t(($) => $.squad_construction.reuse)}</p>
      <p className="whitespace-pre-wrap break-words">{t(($) => $.squad_construction.responsibility)}: {role.responsibility}</p>
      <p>{t(($) => $.squad_construction.reason)}: {role.reason}</p>
      <p>{t(($) => $.squad_construction.deliverables)}: {role.deliverables.join("; ")}</p>
      <p>{t(($) => $.squad_construction.acceptance)}: {role.acceptance.join("; ")}</p>
      <p>{t(($) => $.squad_construction.collaboration)}: {role.collaborates_with.map((target) => suggestion.roles.find((other) => other.id === target)?.title).join("; ")}</p>
      {role.agent.kind === "new_agent" && <>
        <p>{t(($) => $.squad_construction.runtime)}: {candidates?.runtimes.find((runtime) => role.agent.kind === "new_agent" && runtime.id === role.agent.runtime_id)?.name ?? role.agent.runtime_id}</p>
        <p>{t(($) => $.squad_construction.model)}: {role.agent.model ?? t(($) => $.squad_construction.default_model)}</p>
        <p className="whitespace-pre-wrap break-words">{t(($) => $.squad_construction.agent_description)}: {role.agent.description}</p>
        <p className="whitespace-pre-wrap break-words">{t(($) => $.squad_construction.instructions)}: {role.agent.instructions}</p>
      </>}
    </div>)}
    <details><summary>{t(($) => $.squad_construction.final_payload)}</summary><pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all text-caption">{JSON.stringify(request, null, 2)}</pre></details>
    {baseline && <details open><summary>{t(($) => $.squad_construction.previous_plan)}</summary><ul className="space-y-1 text-caption">{changes.map((path) => <li key={path} className="whitespace-pre-wrap break-all"><span>{path}: </span><del>{previous[path] ?? "∅"}</del>{" → "}<ins>{final[path] ?? "∅"}</ins></li>)}</ul></details>}
  </div>;
}

function RoleEditor({ role, candidates, onChange, onSourceChange }: {
  role: Role; candidates?: SquadConstructionOptions; onChange: (change: (role: Role) => Role) => void; onSourceChange: (value: string) => void;
}) {
  const { t } = useT("modals");
  const id = useId();
  const source = role.agent.kind === "existing_agent" ? `agent:${role.agent.agent_id}` : role.agent.kind === "member" ? `member:${role.agent.member_id}` : "new";
  return <div className="space-y-3">
    <label htmlFor={`${id}-title`} className="block space-y-1 text-label"><span>{t(($) => $.squad_construction.role_title)}</span><Input id={`${id}-title`} value={role.title} maxLength={200} onChange={(event) => onChange((current) => ({ ...current, title: event.target.value }))} /></label>
    <label htmlFor={`${id}-responsibility`} className="block space-y-1 text-label"><span>{t(($) => $.squad_construction.responsibility)}</span><Textarea id={`${id}-responsibility`} value={role.responsibility} maxLength={4096} onChange={(event) => onChange((current) => ({ ...current, responsibility: event.target.value, reason: current.reason }))} /></label>
    <label htmlFor={`${id}-deliverables`} className="block space-y-1 text-label"><span>{t(($) => $.squad_construction.deliverables)}</span><Textarea id={`${id}-deliverables`} value={role.deliverables.join("\n")} onChange={(event) => onChange((current) => ({ ...current, deliverables: lines(event.target.value) }))} /></label>
    <label htmlFor={`${id}-acceptance`} className="block space-y-1 text-label"><span>{t(($) => $.squad_construction.acceptance)}</span><Textarea id={`${id}-acceptance`} value={role.acceptance.join("\n")} onChange={(event) => onChange((current) => ({ ...current, acceptance: lines(event.target.value) }))} /></label>
    <label htmlFor={`${id}-source`} className="block space-y-1 text-label"><span>{t(($) => $.squad_construction.source)}</span><select id={`${id}-source`} className={selectClass} value={source} onChange={(event) => onSourceChange(event.target.value)}><option value="new">{t(($) => $.squad_construction.new_agent)}</option>{candidates?.agents.map((agent) => <option key={`agent:${agent.id}`} value={`agent:${agent.id}`} disabled={!agent.runtime_bound}>{t(($) => $.squad_construction.candidate_agent, { name: agent.name })}</option>)}{candidates?.members.map((member) => <option key={`member:${member.id}`} value={`member:${member.id}`}>{t(($) => $.squad_construction.candidate_member, { name: member.name })}</option>)}</select></label>
    <label htmlFor={`${id}-reason`} className="block space-y-1 text-label"><span>{t(($) => $.squad_construction.reason)}</span><Textarea id={`${id}-reason`} value={role.reason} maxLength={4096} onChange={(event) => onChange((current) => ({ ...current, reason: event.target.value }))} /></label>
    {role.agent.kind === "new_agent" && <>
      <label htmlFor={`${id}-runtime`} className="block space-y-1 text-label"><span>{t(($) => $.squad_construction.runtime)}</span><select id={`${id}-runtime`} className={selectClass} value={role.agent.runtime_id ?? ""} onChange={(event) => onChange((current) => {
        if (current.agent.kind !== "new_agent") return current;
        const { runtime_id: _runtime, model: _model, ...agent } = current.agent;
        return { ...current, agent: { ...agent, ...(event.target.value ? { runtime_id: event.target.value } : {}) } };
      })}><option value="">{t(($) => $.squad_construction.requires_runtime)}</option>{candidates?.runtimes.map((runtime) => <option key={runtime.id} value={runtime.id}>{runtime.name}</option>)}</select></label>
      <label htmlFor={`${id}-model`} className="block space-y-1 text-label"><span>{t(($) => $.squad_construction.model)}</span><select id={`${id}-model`} className={selectClass} value={role.agent.model ?? ""} onChange={(event) => onChange((current) => {
        if (current.agent.kind !== "new_agent") return current;
        const { model: _model, ...agent } = current.agent;
        return { ...current, agent: { ...agent, ...(event.target.value ? { model: event.target.value } : {}) } };
      })}><option value="">{t(($) => $.squad_construction.default_model)}</option>{candidates?.runtimes.find((runtime) => role.agent.kind === "new_agent" && runtime.id === role.agent.runtime_id)?.model_ids.map((model) => <option key={model} value={model}>{model}</option>)}</select></label>
      <p className="text-caption text-muted-foreground">{t(($) => $.squad_construction.runtime_note)}</p>
      <label htmlFor={`${id}-agent-description`} className="block space-y-1 text-label"><span>{t(($) => $.squad_construction.agent_description)}</span><Textarea id={`${id}-agent-description`} value={role.agent.description} maxLength={255} onChange={(event) => onChange((current) => current.agent.kind === "new_agent" ? ({ ...current, agent: { ...current.agent, description: event.target.value } }) : current)} /></label>
      <p className="text-caption text-muted-foreground">{t(($) => $.squad_construction.new_agent_note)}</p><label htmlFor={`${id}-agent-name`} className="block space-y-1 text-label"><span>{t(($) => $.squad_construction.agent_name)}</span><Input id={`${id}-agent-name`} value={role.agent.name} maxLength={200} onChange={(event) => onChange((current) => current.agent.kind === "new_agent" ? ({ ...current, agent: { ...current.agent, name: event.target.value } }) : current)} /></label><label htmlFor={`${id}-instructions`} className="block space-y-1 text-label"><span>{t(($) => $.squad_construction.instructions)}</span><Textarea id={`${id}-instructions`} value={role.agent.instructions} maxLength={32768} onChange={(event) => onChange((current) => current.agent.kind === "new_agent" ? ({ ...current, agent: { ...current.agent, instructions: event.target.value } }) : current)} /></label></>}
  </div>;
}
