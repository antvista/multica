"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { useWorkspaceId } from "@multica/core/hooks";
import { graphKeys, starterWorkflowGraph, workflowGraphOptions } from "@multica/core/issue-workflows/graph";
import { graphDraftProblems } from "@multica/core/issue-workflows/graph-validation";
import { GraphSchema, type WorkflowGraph } from "@multica/core/issue-workflows/graph-schema";
import { Button } from "@multica/ui/components/ui/button";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { useT } from "../i18n";
import { WorkflowGraphDiagram } from "./workflow-graph-diagram";
import { WorkflowGraphForm } from "./workflow-graph-form";
import { WorkflowGraphPreview } from "./workflow-graph-preview";

export function WorkflowGraphEditor({ workflowId, canEdit }: { workflowId: string | null; canEdit: boolean }) {
 const { t } = useT("issues");
 const [open,setOpen]=useState(true);
 return <details open={open} className="rounded-lg border bg-card" onToggle={(event)=>setOpen(event.currentTarget.open)}>
  <summary className="cursor-pointer px-4 py-3 text-body font-medium">{t(($)=>$.graph.title)}</summary>
  {open && (workflowId ? <GraphEditor key={workflowId} workflowId={workflowId} canEdit={canEdit} /> : <p className="p-4 text-body text-muted-foreground">{t(($)=>$.graph.save_first)}</p>)}
 </details>;
}
function GraphEditor({workflowId,canEdit}:{workflowId:string;canEdit:boolean}) {
 const { t }=useT("issues"); const wsId=useWorkspaceId(); const qc=useQueryClient();
 const query=useQuery(workflowGraphOptions(wsId,workflowId));
 const [draft,setDraft]=useState<{text:string;version:number}|null>(null); const [invalid,setInvalid]=useState(false);
 const [formValid,setFormValid]=useState(true); const [formEpoch,setFormEpoch]=useState(0);
 const updateText=(value:string)=>{setDraft({text:value,version:draft?.version??query.data?.version??0});setInvalid(false);save.reset();};
 const save=useMutation({mutationFn:(request:{graph:WorkflowGraph;version:number})=>api.saveWorkflowGraph(wsId,workflowId,request.graph,request.version),retry:false,onSuccess:(data)=>{
  qc.setQueryData(graphKeys.definition(wsId,workflowId),data);
  setDraft({text:JSON.stringify(data.graph,null,2),version:data.version});
 }});
 const text=draft?.text??JSON.stringify(query.data?.graph??starterWorkflowGraph,null,2);
 const parsed=(()=>{try{return GraphSchema.safeParse(JSON.parse(text));}catch{return null;}})();
 const graphValid=!!parsed?.success&&graphDraftProblems(parsed.data).length===0;
 const submit=()=>{if(!parsed?.success||!graphValid||!formValid){setInvalid(true);return;}setInvalid(false);save.mutate({graph:parsed.data,version:draft?.version??query.data?.version??0});};
 return <div className="space-y-3 border-t p-4">
  <p className="text-caption text-muted-foreground">{t(($)=>$.graph.hint)}</p>
  {query.isError && <div role="alert" className="text-body text-destructive">{t(($)=>$.graph.failed)} <Button variant="outline" size="sm" disabled={query.isFetching} onClick={()=>void query.refetch()}>{t(($)=>$.graph.refresh)}</Button></div>}
  {parsed?.success && <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]"><div className="min-w-0 space-y-4">{graphValid&&<WorkflowGraphDiagram graph={parsed.data}/>}<WorkflowGraphPreview graph={parsed.data} disabled={!graphValid||!formValid||save.isPending}/></div><WorkflowGraphForm key={formEpoch} graph={parsed.data} disabled={!canEdit||save.isPending||query.isPending||query.isError} onChange={graph=>updateText(JSON.stringify(graph,null,2))} onValidityChange={setFormValid}/></div>}
  <details className="rounded-md border bg-background p-3"><summary className="cursor-pointer text-caption font-medium">{t(($)=>$.graph.designer.advanced)}</summary><label className="mt-3 block text-body">{t(($)=>$.graph.definition)}<Textarea aria-label={t(($)=>$.graph.definition)} className="mt-2 min-h-72 font-mono text-caption" value={text} disabled={!canEdit||save.isPending||query.isPending||query.isError} onChange={event=>{updateText(event.target.value);setFormValid(true);setFormEpoch(epoch=>epoch+1);}}/></label></details>
  {invalid&&<p role="alert" className="text-destructive">{t(($)=>$.graph.invalid)}</p>}
  {save.isError&&<p role="alert" className="text-destructive">{t(($)=>$.graph.failed)}</p>}
  {save.isSuccess&&<p role="status" className="text-caption">{t(($)=>$.graph.saved)}</p>}
  {canEdit&&<div className="flex gap-2"><Button variant="outline" disabled={save.isPending} onClick={()=>{updateText(JSON.stringify(starterWorkflowGraph,null,2));setFormValid(true);setFormEpoch(epoch=>epoch+1);}}>{t(($)=>$.graph.template)}</Button><Button disabled={!formValid||(parsed?.success&&!graphValid)||save.isPending||query.isPending||query.isError} onClick={submit}>{t(($)=>$.graph.save)}</Button></div>}
 </div>;
}
