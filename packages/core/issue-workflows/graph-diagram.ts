import type { WorkflowGraph, WorkflowGraphRun } from "./graph-schema";

type NodeStates = WorkflowGraphRun["state"]["nodes"];
function escaped(text: string): string {
 return text.replace(/[&"<>[\]{}|`\\\r\n#]/g, character => character === "\n" || character === "\r" ? " " : `#${character.charCodeAt(0)};`);
}

/** Converts only structured graph data; user text cannot inject Mermaid directives. */
export function graphToMermaid(graph: WorkflowGraph, states: NodeStates = {}, types: Partial<Record<string,string>> = {}, statuses: Partial<Record<string,string>> = {}, defaultLabel = "Default"): string {
 const ids = new Map(graph.nodes.map((node,index)=>[node.id,`n${index}`]));
 const lines = ["flowchart TD"];
 for (const node of graph.nodes) {
  const id=ids.get(node.id)!;
  const state=states[node.id];
  const text=escaped([node.label??node.id, types[node.type]??node.type, state ? statuses[state.status]??state.status : ""].filter(Boolean).join(" · "));
  lines.push(node.type==="condition"?`${id}{"${text}"}`:node.type==="start"||node.type==="end"?`${id}(["${text}"])`:`${id}["${text}"]`);
 }
 let edgeIndex=0;
 for(const node of graph.nodes){
  const edges=node.type==="condition"?[...(node.cases??[]).map(branch=>({target:branch.target,label:`${branch.when.path} ${branch.when.op}${branch.when.op==="exists"?"":` ${JSON.stringify(branch.when.value)}`}`})),{target:node.default??"",label:defaultLabel}]:(node.next??[]).map(target=>({target,label:""}));
  for(const edge of edges){
   if(!ids.has(edge.target))continue;
   lines.push(`${ids.get(node.id)} -->${edge.label?`|"${escaped(edge.label)}"|`:""} ${ids.get(edge.target)}`);
   const source=states[node.id];
   if(source?.status==="succeeded"&&source.route?.includes(edge.target))lines.push(`linkStyle ${edgeIndex} stroke:#059669,stroke-width:3px`);
   else if(source?.status==="skipped"||(source?.status==="succeeded"&&!source.route?.includes(edge.target)))lines.push(`linkStyle ${edgeIndex} stroke:#94a3b8,stroke-dasharray:4 4`);
   edgeIndex++;
  }
 }
 const styles:Record<string,string>={ready:"fill:#eff6ff,stroke:#2563eb,color:#1e3a8a",running:"fill:#fffbeb,stroke:#d97706,color:#78350f",succeeded:"fill:#ecfdf5,stroke:#059669,color:#064e3b",failed:"fill:#fef2f2,stroke:#dc2626,color:#7f1d1d",skipped:"fill:#f8fafc,stroke:#94a3b8,color:#64748b,stroke-dasharray:4 4",pending:"fill:#f8fafc,stroke:#94a3b8,color:#334155",cancelled:"fill:#f8fafc,stroke:#94a3b8,color:#64748b"};
 for(const [status,style] of Object.entries(styles)){
  lines.push(`classDef ${status} ${style}`);
  const matching=graph.nodes.filter(node=>states[node.id]?.status===status).map(node=>ids.get(node.id));
  if(matching.length)lines.push(`class ${matching.join(",")} ${status}`);
 }
 return lines.join("\n");
}

export interface WorkflowStepPreview {
 id: string;
 label: string;
 handler?: string | null;
 next?: string;
 back?: string;
 explicitNext?: boolean;
}

/** A view of status configuration, not an executable DAG or a persisted run. */
export function workflowStepsToMermaid(steps: readonly WorkflowStepPreview[], nextLabel: string, backLabel: string): { chart: string; problems: string[] } {
 const ids=new Map(steps.map((step,index)=>[step.id,`s${index}`]));
 const problems:string[]=[];
 if(!steps.length)problems.push("workflow has no steps");
 if(ids.size!==steps.length)problems.push("duplicate step ID");
 const lines=["flowchart LR"];
 for(const step of steps){
  if(!step.id||!step.label.trim())problems.push("step ID and label are required");
  const text=escaped([step.label,step.handler].filter(Boolean).join(" · "));
  const id=ids.get(step.id)!;
  lines.push(step.id==="done"||step.id==="cancelled"?`${id}(["${text}"])`:`${id}["${text}"]`);
  for(const target of [step.next,step.back])if(target&&!ids.has(target))problems.push(`${step.id}: missing target ${target}`);
 }
 for(const step of steps){
  if(step.next&&ids.has(step.next))lines.push(step.explicitNext?`${ids.get(step.id)} -. "${escaped(nextLabel)}" .-> ${ids.get(step.next)}`:`${ids.get(step.id)} --> ${ids.get(step.next)}`);
  if(step.back&&ids.has(step.back))lines.push(`${ids.get(step.id)} -. "${escaped(backLabel)}" .-> ${ids.get(step.back)}`);
 }
 return {chart:lines.join("\n"),problems:[...new Set(problems)]};
}
