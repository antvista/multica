"use client";

import { useEffect, useState } from "react";
import { graphDraftProblems, graphNodeReferences } from "@multica/core/issue-workflows/graph-validation";
import type { WorkflowGraph } from "@multica/core/issue-workflows/graph-schema";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { useT } from "../i18n";

type Node=WorkflowGraph["nodes"][number];
type Case=NonNullable<Node["cases"]>[number];
const selectClass="mt-1 h-9 w-full rounded-md border bg-background px-2 text-body disabled:opacity-50";

export function WorkflowGraphForm({graph,disabled,onChange,onValidityChange}:{graph:WorkflowGraph;disabled:boolean;onChange:(graph:WorkflowGraph)=>void;onValidityChange:(valid:boolean)=>void}) {
 const {t}=useT("issues");
 const [selected,setSelected]=useState(graph.entry);
 const [values,setValues]=useState<Record<string,string>>({});
 const [errors,setErrors]=useState<Record<string,boolean>>({});
 const problems=graphDraftProblems(graph);
 const formValid=!Object.values(errors).some(Boolean)&&problems.length===0;
 useEffect(()=>onValidityChange(formValid),[formValid,onValidityChange]);
 const node=graph.nodes.find(item=>item.id===selected)??graph.nodes[0];
 if(!node)return null;
 const referencedBy=graphNodeReferences(graph,node.id);
 const types=t(($)=>$.graph.designer.types,{returnObjects:true});
 const choices=graph.nodes.filter(item=>item.id!==node.id&&item.type!=="start");
 const patch=(changed:Node)=>onChange({...graph,nodes:graph.nodes.map(item=>item.id===node.id?changed:item)});
 const caseKey=(index:number)=>`${node.id}:${index}`;
 const clearValues=()=>{
  const keep=(key:string)=>!key.startsWith(`${node.id}:`);
  setValues(previous=>Object.fromEntries(Object.entries(previous).filter(([key])=>keep(key))));
  setErrors(previous=>Object.fromEntries(Object.entries(previous).filter(([key])=>keep(key))));
 };
 const removeCase=(index:number)=>{
  patch({...node,cases:node.cases?.filter((_,i)=>i!==index)});
  const shift=<T,>(previous:Record<string,T>)=>Object.fromEntries(Object.entries(previous).flatMap(([key,value])=>{
   if(!key.startsWith(`${node.id}:`))return [[key,value]];
   const ordinal=Number(key.slice(node.id.length+1));
   return ordinal===index?[]:[[`${node.id}:${ordinal>index?ordinal-1:ordinal}`,value]];
  }));
  setValues(shift);setErrors(shift);
 };
 const updateCase=(index:number,branch:Case)=>patch({...node,cases:node.cases?.map((item,i)=>i===index?branch:item)});
 const updateValue=(index:number,text:string)=>{
  const key=caseKey(index);setValues(previous=>({...previous,[key]:text}));
  let error=false;
  try{
   const value:unknown=JSON.parse(text);const branch=node.cases?.[index];
   if(!branch|| !(value===null||typeof value==="string"||typeof value==="number"||typeof value==="boolean"))throw new Error("Scalar required");
   if(["gt","gte","lt","lte"].includes(branch.when.op)&&typeof value!=="number")throw new Error("Number required");
   updateCase(index,{...branch,when:{...branch.when,value}});
  }catch{error=true;}
  const next={...errors,[key]:error};setErrors(next);
 };
 const target=(label:string,value:string,onTarget:(value:string)=>void)=> <label className="block text-caption font-medium">{label}<select aria-label={label} className={selectClass} value={value} disabled={disabled} onChange={event=>onTarget(event.target.value)}><option value="">{"—"}</option>{choices.map(item=><option key={item.id} value={item.id}>{item.label??item.id}</option>)}</select></label>;
 return <div className="space-y-4 rounded-lg border bg-card p-4">
  <div><h3 className="text-body font-semibold">{t(($)=>$.graph.designer.configure)}</h3><p className="mt-1 text-caption text-muted-foreground">{t(($)=>$.graph.designer.guide)}</p></div>
  <label className="block text-caption font-medium">{t(($)=>$.graph.designer.node)}<select aria-label={t(($)=>$.graph.designer.node)} className={selectClass} value={node.id} onChange={event=>{setSelected(event.target.value);}}>{graph.nodes.map(item=><option key={item.id} value={item.id}>{item.label??item.id} · {types[item.type]}</option>)}</select></label>
  <p className="font-mono text-caption text-muted-foreground">{node.id}</p>
  <label className="block text-caption font-medium">{t(($)=>$.graph.designer.name)}<Input aria-label={t(($)=>$.graph.designer.name)} className="mt-1" value={node.label??""} disabled={disabled} onChange={event=>patch({...node,label:event.target.value})}/></label>
  <label className="block text-caption font-medium">{t(($)=>$.graph.designer.type)}<select aria-label={t(($)=>$.graph.designer.type)} className={selectClass} value={node.type} disabled={disabled||node.type==="start"||node.type==="end"} onChange={event=>{
   const type=event.target.value as Node["type"];
   const base={id:node.id,label:node.label,type};
   patch(type==="condition"?{...base,cases:[{when:{path:"input.priority",op:"eq",value:"high"},target:choices[0]?.id??""}],default:choices[1]?.id??""}:{...base,next:type==="fork"?choices.slice(0,2).map(item=>item.id):[choices[0]?.id??""]});clearValues();
  }}>{Object.entries(types).map(([type,label])=><option key={type} value={type} disabled={type==="start"||type==="end"}>{label}</option>)}</select></label>
  {node.type==="condition"&&<div className="space-y-3">{node.cases?.map((branch,index)=><fieldset key={caseKey(index)} className="space-y-2 rounded-md border bg-background p-3"><legend className="px-1 font-mono text-caption">{index+1}</legend>
   <label className="block text-caption">{t(($)=>$.graph.designer.path)}<Input aria-label={`${t(($)=>$.graph.designer.path)} ${index+1}`} value={branch.when.path} disabled={disabled} onChange={event=>updateCase(index,{...branch,when:{...branch.when,path:event.target.value}})}/></label>
   <label className="block text-caption">{t(($)=>$.graph.designer.operator)}<select aria-label={`${t(($)=>$.graph.designer.operator)} ${index+1}`} className={selectClass} value={branch.when.op} disabled={disabled} onChange={event=>{
    const op=event.target.value as Case["when"]["op"];
    const key=caseKey(index);
    const text=values[key]??JSON.stringify(branch.when.value===undefined?"":branch.when.value);
    const when:Case["when"]={path:branch.when.path,op};
    let invalid=false;
    if(op!=="exists"){
     try{
      const value:unknown=JSON.parse(text);
      if(!(value===null||typeof value==="string"||typeof value==="number"||typeof value==="boolean"))throw new Error("Scalar required");
      when.value=value;
      if(["gt","gte","lt","lte"].includes(op)&&typeof value!=="number")invalid=true;
     }catch{invalid=true;when.value=branch.when.value===undefined?"":branch.when.value;}
     setValues(previous=>({...previous,[key]:text}));
    }else{setValues(previous=>{const next={...previous};delete next[key];return next;});}
    setErrors(previous=>({...previous,[key]:invalid}));updateCase(index,{...branch,when});
   }}>{["eq","ne","gt","gte","lt","lte","exists"].map(op=><option key={op} value={op}>{op}</option>)}</select></label>
   {branch.when.op!=="exists"&&<label className="block text-caption">{t(($)=>$.graph.designer.value)}<Input aria-label={`${t(($)=>$.graph.designer.value)} ${index+1}`} aria-invalid={!!errors[caseKey(index)]} className="font-mono" value={values[caseKey(index)]??JSON.stringify(branch.when.value===undefined?"":branch.when.value)} disabled={disabled} onChange={event=>updateValue(index,event.target.value)}/><span className="mt-1 block text-caption text-muted-foreground">{t(($)=>$.graph.designer.value_hint)}</span></label>}
   {target(`${t(($)=>$.graph.designer.next)} ${index+1}`,branch.target,value=>updateCase(index,{...branch,target:value}))}
   <Button type="button" variant="ghost" size="sm" disabled={disabled||node.cases?.length===1} onClick={()=>removeCase(index)}>{t(($)=>$.graph.designer.remove_condition)}</Button>
  </fieldset>)}
  {target(t(($)=>$.graph.designer.default_route),node.default??"",value=>patch({...node,default:value}))}
  <Button type="button" variant="outline" size="sm" disabled={disabled||(node.cases?.length??0)>=16} onClick={()=>patch({...node,cases:[...(node.cases??[]),{when:{path:"input.priority",op:"eq",value:""},target:choices[0]?.id??""}]})}>{t(($)=>$.graph.designer.add_condition)}</Button></div>}
  {node.type==="fork"&&<fieldset className="space-y-2 rounded-md border bg-background p-3"><legend className="px-1 text-caption font-medium">{t(($)=>$.graph.designer.branches)}</legend>{choices.map(item=><label key={item.id} className="flex items-center gap-2 text-body"><input type="checkbox" checked={node.next?.includes(item.id)??false} disabled={disabled} onChange={event=>patch({...node,next:event.target.checked?[...(node.next??[]),item.id]:node.next?.filter(id=>id!==item.id)})}/>{item.label??item.id}</label>)}</fieldset>}
  {node.type!=="condition"&&node.type!=="fork"&&node.type!=="end"&&target(t(($)=>$.graph.designer.next),node.next?.[0]??"",value=>patch({...node,next:[value]}))}
  {!formValid&&<div role="alert" className="text-caption text-destructive"><p>{t(($)=>$.graph.designer.invalid_form)}</p>{problems.map(problem=><p key={problem} className="font-mono">{problem}</p>)}</div>}
  {!!referencedBy.length&&<p className="text-caption text-muted-foreground">{t(($)=>$.graph.designer.node)}: {referencedBy.join(", ")} → {node.id}</p>}
  <div className="flex flex-wrap gap-2"><Button type="button" variant="outline" size="sm" disabled={disabled||graph.nodes.length>=100} onClick={()=>{
   let index=1;while(graph.nodes.some(item=>item.id===`task_${index}`))index++;
   const id=`task_${index}`;onChange({...graph,nodes:[...graph.nodes,{id,type:"task",next:[graph.nodes.find(item=>item.type==="end")?.id??""]}]});setSelected(id);
  }}>{t(($)=>$.graph.designer.add_node)}</Button><Button type="button" variant="ghost" size="sm" disabled={disabled||node.type==="start"||node.type==="end"||referencedBy.length>0} onClick={()=>{if(referencedBy.length)return;onChange({...graph,nodes:graph.nodes.filter(item=>item.id!==node.id)});setSelected(graph.entry);clearValues();}}>{t(($)=>$.graph.designer.delete_node)}</Button></div>
 </div>;
}
