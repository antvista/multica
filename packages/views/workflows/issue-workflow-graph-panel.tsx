"use client";

import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { useAuthStore } from "@multica/core/auth";
import { useWorkspaceId } from "@multica/core/hooks";
import { graphKeys, workflowGraphRunsOptions } from "@multica/core/issue-workflows/graph";
import { GraphObjectSchema, type GraphAction, type WorkflowGraphRun } from "@multica/core/issue-workflows/graph-schema";
import { memberListOptions } from "@multica/core/workspace/queries";
import { Button } from "@multica/ui/components/ui/button";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { useT } from "../i18n";
import { WorkflowGraphRunCard } from "./workflow-graph-run-card";

export function IssueWorkflowGraphPanel({issueId,hasProject}:{issueId:string;hasProject:boolean}) {
 const {t}=useT("issues"); const [open,setOpen]=useState(false);const wsId=useWorkspaceId();
 if(!hasProject)return null;
 return <details className="mt-4 rounded-lg border bg-card" onToggle={event=>setOpen(event.currentTarget.open)}><summary className="cursor-pointer p-4 text-body font-medium">{t(($)=>$.graph.title)}</summary>{open&&<RunPanel key={`${wsId}:${issueId}`} issueId={issueId}/>}</details>;
}
function RunPanel({issueId}:{issueId:string}) {
 const {t}=useT("issues"); const wsId=useWorkspaceId();const qc=useQueryClient();const userId=useAuthStore(state=>state.user?.id);
 const query=useQuery(workflowGraphRunsOptions(wsId,issueId));const {data:members=[]}=useQuery(memberListOptions(wsId));
 const admin=members.some(member=>member.user_id===userId&&(member.role==="owner"||member.role==="admin"));
 const run=query.data?.runs.find(item=>item.state.status==="active"||item.state.status==="blocked")??query.data?.runs[0];const active=run&&(run.state.status==="active"||run.state.status==="blocked");
 const [input,setInput]=useState('{"priority":"high"}'); const [error,setError]=useState<string|null>(null);
 const request=useRef<{key:string;id:string}|null>(null);
 const idFor=(key:string)=>{if(request.current?.key!==key)request.current={key,id:crypto.randomUUID()};return request.current.id;};
 const acceptRun=async(data:WorkflowGraphRun)=>{
  const key=graphKeys.runs(wsId,issueId);
  await qc.cancelQueries({queryKey:key,exact:true});
  qc.setQueryData<{runs:WorkflowGraphRun[]}>(key,previous=>({runs:[data,...(previous?.runs??[]).filter(item=>item.id!==data.id)]}));
  request.current=null;
  await qc.invalidateQueries({queryKey:key,exact:true});
 };
 const start=useMutation({mutationFn:async()=>{
  let parsed:Record<string,unknown>;try{parsed=GraphObjectSchema.parse(JSON.parse(input));}catch{throw new Error(t(($)=>$.graph.invalid));}
  return api.startWorkflowGraphRun(wsId,issueId,parsed,idFor(`start:${input}`));
 },retry:false,onSuccess:acceptRun,onError:()=>void query.refetch()});
 const change=useMutation({mutationFn:async(action:GraphAction)=>{
  if(!run)throw new Error("No run");
  const key=JSON.stringify({runId:run.id,revision:run.revision,action});
  return api.applyWorkflowGraphAction(wsId,issueId,run.id,action,run.revision,idFor(key));
 },retry:false,onSuccess:acceptRun,onError:()=>void query.refetch()});
 const act=async(action:GraphAction)=>{setError(null);try{await change.mutateAsync(action);}catch{setError(t(($)=>$.graph.failed));}};
 const pending=start.isPending||change.isPending;
 return <div className="space-y-3 border-t p-4">
  <p className="text-caption text-muted-foreground">{t(($)=>$.graph.hint)}</p>
  <Button variant="outline" size="sm" disabled={pending||query.isFetching} onClick={()=>void query.refetch()}>{t(($)=>$.graph.refresh)}</Button>
  {(query.isError||error)&&<p role="alert" className="text-body text-destructive">{error??t(($)=>$.graph.failed)}</p>}
  {!run&&!query.isPending&&!query.isError&&<p className="text-body text-muted-foreground">{t(($)=>$.graph.empty)}</p>}
  {!active&&!query.isPending&&!query.isError&&<div className="space-y-2"><label className="block text-body">{t(($)=>$.graph.input)}<Textarea aria-label={t(($)=>$.graph.input)} value={input} disabled={pending} onChange={event=>setInput(event.target.value)} className="mt-2 font-mono" /></label><Button disabled={pending||!userId} onClick={async()=>{setError(null);try{await start.mutateAsync();}catch{setError(t(($)=>$.graph.failed));}}}>{t(($)=>$.graph.start)}</Button></div>}
  {run&&<WorkflowGraphRunCard run={run} canManage={!!userId&&(run.owner_id===userId||admin)} pending={pending} onAction={act}/>}
 </div>;
}
