"use client";

import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { useWorkspaceId } from "@multica/core/hooks";
import { GraphObjectSchema, GraphMockResultsSchema, type WorkflowGraph, type GraphMockResults } from "@multica/core/issue-workflows/graph-schema";
import { Button } from "@multica/ui/components/ui/button";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { Eye } from "@multica/ui/icons";
import { WorkflowGraphDiagram } from "./workflow-graph-diagram";
import { useT } from "../i18n";

export function WorkflowGraphPreview({graph,disabled}:{graph:WorkflowGraph;disabled:boolean}) {
 const {t}=useT("issues");const wsId=useWorkspaceId();
 const [input,setInput]=useState('{"priority":"high"}');const [mocks,setMocks]=useState("{}");const [invalid,setInvalid]=useState(false);
 const key=JSON.stringify({wsId,graph,input,mocks});
 const preview=useMutation({mutationFn:(request:{key:string;graph:WorkflowGraph;input:Record<string,unknown>;mocks:GraphMockResults})=>api.previewWorkflowGraph(wsId,request.graph,request.input,request.mocks),retry:false});
 const current=preview.variables?.key===key;
 const submit=()=>{
  try{
   const parsedInput=GraphObjectSchema.parse(JSON.parse(input));const parsedMocks=GraphMockResultsSchema.parse(JSON.parse(mocks));
   setInvalid(false);preview.mutate({key,graph,input:parsedInput,mocks:parsedMocks});
  }catch{setInvalid(true);preview.reset();}
 };
 return <section className="space-y-4 rounded-lg border bg-card p-4">
  <div className="flex items-center gap-2"><Eye aria-hidden="true" className="size-4"/><h3 className="text-body font-semibold">{t(($)=>$.graph.designer.preview)}</h3></div>
  <p className="rounded-md border border-amber-200 bg-amber-50 p-3 text-caption text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">{t(($)=>$.graph.designer.preview_notice)}</p>
  <div className="grid gap-3 lg:grid-cols-2"><label className="block text-caption font-medium">{t(($)=>$.graph.input)}<Textarea aria-label={t(($)=>$.graph.input)} className="mt-2 min-h-28 font-mono" value={input} onChange={event=>{setInput(event.target.value);setInvalid(false);}}/></label><label className="block text-caption font-medium">{t(($)=>$.graph.designer.mock_results)}<Textarea aria-label={t(($)=>$.graph.designer.mock_results)} className="mt-2 min-h-28 font-mono" value={mocks} onChange={event=>{setMocks(event.target.value);setInvalid(false);}}/><span className="mt-1 block text-caption font-normal text-muted-foreground">{t(($)=>$.graph.designer.mock_hint)}</span></label></div>
  <Button type="button" variant="outline" disabled={disabled||preview.isPending||!wsId} aria-busy={preview.isPending} onClick={submit}><Eye aria-hidden="true" className="size-3.5"/>{t(($)=>$.graph.designer.simulate)}</Button>
  {(invalid||(current&&preview.isError))&&<p role="alert" className="text-caption text-destructive">{t(($)=>$.graph.designer.preview_failed)}</p>}
  {current&&preview.isSuccess&&<div className="space-y-3"><p role="status" className="text-body font-medium">{t(($)=>$.graph.designer.preview)} · {t(($)=>$.graph.states[preview.data.state.status])}</p><WorkflowGraphDiagram graph={preview.data.state.graph} states={preview.data.state.nodes}/><p className="text-caption text-muted-foreground">{t(($)=>$.graph.designer.waiting)}</p>{Object.entries(preview.data.state.nodes).filter(([,state])=>state.output||state.error).map(([id,state])=><details key={id} className="rounded-md border p-3 text-caption"><summary className="cursor-pointer font-medium">{id} · {t(($)=>$.graph.states[state.status])}</summary><pre className="mt-2 overflow-auto whitespace-pre-wrap break-words">{state.error??JSON.stringify(state.output,null,2)}</pre></details>)}</div>}
 </section>;
}
