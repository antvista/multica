"use client";

import { useId, useMemo } from "react";
import { workflowStepsToMermaid, type WorkflowStepPreview } from "@multica/core/issue-workflows/graph-diagram";
import { MermaidBlock } from "../editor/mermaid-block";
import { useT } from "../i18n";

export function WorkflowStepsPreview({steps}:{steps:readonly WorkflowStepPreview[]}) {
 const {t}=useT("issues");const titleId=useId();
 const title=t(($)=>$.graph.configuration.title);
 const next=t(($)=>$.graph.configuration.next);const back=t(($)=>$.graph.configuration.back);
 const {chart,problems}=useMemo(()=>workflowStepsToMermaid(steps,next,back),[steps,next,back]);
 return <section aria-labelledby={titleId} className="min-w-0 space-y-3 rounded-lg border bg-card p-4">
  <h2 id={titleId} className="text-body font-semibold">{title}</h2>
  <p className="text-caption text-muted-foreground">{t(($)=>$.graph.configuration.hint)}</p>
  {problems.length>0?<div role="alert" className="text-caption text-destructive"><p>{t(($)=>$.graph.configuration.invalid)}</p>{problems.map(problem=><p key={problem} className="font-mono">{problem}</p>)}</div>:<MermaidBlock chart={chart} title={title}/>}
  <ol className="flex flex-wrap gap-2" aria-label={title}>{steps.map((step,index)=><li key={`${step.id}:${index}`} className="rounded-md border bg-background px-2.5 py-1.5 text-caption"><strong>{step.label}</strong>{step.handler&&<span className="ml-2 text-muted-foreground">{step.handler}</span>}</li>)}</ol>
 </section>;
}
