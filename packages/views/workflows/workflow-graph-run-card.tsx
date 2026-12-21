"use client";

import { useState } from "react";
import { GraphObjectSchema, type GraphAction, type WorkflowGraphRun } from "@multica/core/issue-workflows/graph-schema";
import { Button } from "@multica/ui/components/ui/button";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { useT } from "../i18n";
import { WorkflowGraphDiagram } from "./workflow-graph-diagram";

export function WorkflowGraphRunCard({run,canManage,pending,onAction}:{run:WorkflowGraphRun;canManage:boolean;pending:boolean;onAction:(action:GraphAction)=>Promise<unknown>}) {
 const {t}=useT("issues");
 const terminal=run.state.status==="succeeded"||run.state.status==="cancelled";
 return <section className="space-y-3 rounded-lg border bg-card p-4">
  <div className="flex flex-wrap items-center justify-between gap-2"><p role="status" className="font-medium">{t(($)=>$.graph.states[run.state.status])} <span className="text-caption text-muted-foreground">{`${run.graph_version} / ${run.revision}`}</span></p>{canManage&&!terminal&&<Button size="sm" variant="outline" disabled={pending} onClick={()=>void onAction({type:"cancel"})}>{t(($)=>$.graph.cancel)}</Button>}</div>
  <WorkflowGraphDiagram graph={run.state.graph} states={run.state.nodes}/>
  <div className="grid gap-3 lg:grid-cols-2">{run.state.graph.nodes.map(node=>{
   const state=run.state.nodes[node.id];if(!state)return null;
   return <NodeCard key={`${run.id}:${node.id}:${state.attempt}`} nodeId={node.id} title={node.label??node.id} state={state} canManage={canManage&&!terminal&&node.type==="task"} pending={pending} onAction={onAction} />;
  })}</div>
 </section>;
}
function NodeCard({nodeId,title,state,canManage,pending,onAction}:{nodeId:string;title:string;state:WorkflowGraphRun["state"]["nodes"][string];canManage:boolean;pending:boolean;onAction:(action:GraphAction)=>Promise<unknown>}) {
 const {t}=useT("issues");const [output,setOutput]=useState("{}");const [reason,setReason]=useState("");const [invalid,setInvalid]=useState(false);
 const act=(type:GraphAction["type"])=>{
  let value:Record<string,unknown>|undefined;
  if(type==="succeed"){try{value=GraphObjectSchema.parse(JSON.parse(output));}catch{setInvalid(true);return;}}
  setInvalid(false);void onAction({type,node_id:nodeId,attempt:state.attempt,...(value?{output:value}:{}),...(type==="fail"?{error:reason}:{})});
 };
 return <article data-testid={`graph-node-${nodeId}`} className="space-y-2 rounded-md border p-3">
  <div className="flex justify-between gap-2 text-body"><strong>{title}</strong><span>{t(($)=>$.graph.states[state.status])}</span></div>
  <p className="text-caption text-muted-foreground">{t(($)=>$.graph.attempt,{count:state.attempt})}</p>
  {state.error&&<p className="text-caption text-destructive">{state.error}</p>}
  {state.output&&<pre className="max-h-32 overflow-auto whitespace-pre-wrap break-words rounded bg-muted p-2 text-caption">{JSON.stringify(state.output,null,2)}</pre>}
  {!!state.history?.length&&<details className="text-caption"><summary className="cursor-pointer">{t(($)=>$.graph.attempt,{count:state.history.length})}</summary>{state.history.map((record,index)=><div key={`${record.attempt}:${index}`} className="py-1">#{record.attempt} · {t(($)=>$.graph.states[record.status])}{record.error&&` · ${record.error}`}</div>)}</details>}
  {canManage&&state.status==="ready"&&<Button size="sm" disabled={pending} onClick={()=>act("start")}>{t(($)=>$.graph.begin)}</Button>}
  {canManage&&state.status==="running"&&<div className="space-y-2"><label className="block text-caption">{t(($)=>$.graph.output)}<Textarea aria-label={`${title}: ${t(($)=>$.graph.output)}`} value={output} disabled={pending} onChange={e=>setOutput(e.target.value)} className="mt-1 font-mono" /></label><label className="block text-caption">{t(($)=>$.graph.reason)}<Textarea aria-label={`${title}: ${t(($)=>$.graph.reason)}`} value={reason} disabled={pending} onChange={e=>setReason(e.target.value)} /></label><div className="flex gap-2"><Button size="sm" disabled={pending} onClick={()=>act("succeed")}>{t(($)=>$.graph.complete)}</Button><Button variant="outline" size="sm" disabled={pending||!reason.trim()} onClick={()=>act("fail")}>{t(($)=>$.graph.fail)}</Button></div></div>}
  {canManage&&state.status==="failed"&&<Button variant="outline" size="sm" disabled={pending} onClick={()=>act("retry")}>{t(($)=>$.graph.retry)}</Button>}
  {invalid&&<p role="alert" className="text-caption text-destructive">{t(($)=>$.graph.invalid)}</p>}
 </article>;
}
