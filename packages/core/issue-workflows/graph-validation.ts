import type { WorkflowGraph } from "./graph-schema";

type Node=WorkflowGraph["nodes"][number];
function targets(node:Node):string[]{return node.type==="condition"?[...(node.cases??[]).map(branch=>branch.target),node.default??""]:node.next??[];}
export function graphNodeReferences(graph:WorkflowGraph,id:string):string[]{
 return graph.nodes.filter(node=>node.id!==id&&(targets(node).includes(id)||node.cases?.some(branch=>branch.when.path.startsWith(`nodes.${id}.`)))).map(node=>node.id);
}

/** Draft validation only; the server remains the authoritative execution validator. */
export function graphDraftProblems(graph:WorkflowGraph):string[]{
 const errors:string[]=[];const nodes=new Map(graph.nodes.map(node=>[node.id,node]));const parents=new Map<string,string[]>();
 const idPattern=/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;
 if(nodes.size!==graph.nodes.length)errors.push("duplicate node ID");
 if(graph.nodes.filter(node=>node.type==="start").length!==1||nodes.get(graph.entry)?.type!=="start")errors.push("one start must be the entry");
 if(graph.nodes.filter(node=>node.type==="end").length!==1)errors.push("one end is required");
 for(const node of graph.nodes){
  const edge=targets(node);
  if(!idPattern.test(node.id))errors.push(`${node.id}: invalid ID`);
  if(node.type==="end"&&edge.length!==0)errors.push(`${node.id}: end has successors`);
  if(["start","task","join"].includes(node.type)&&edge.length!==1)errors.push(`${node.id}: one successor is required`);
  if(node.type==="fork"&&(edge.length<2||edge.length>16))errors.push(`${node.id}: parallel needs 2..16 branches`);
  if(node.type==="condition"&&(!(node.cases?.length)||node.cases.length>16||!node.default||!!node.next?.length))errors.push(`${node.id}: conditions and default route are required`);
  if(new Set(edge).size!==edge.length)errors.push(`${node.id}: duplicate route`);
  for(const target of edge){if(!nodes.has(target))errors.push(`${node.id}: missing target ${target}`);parents.set(target,[...(parents.get(target)??[]),node.id]);}
  for(const branch of node.cases??[]){
   const parts=branch.when.path.split(".");
   if(parts.length<2||parts.length>10||!["input","nodes"].includes(parts[0]??"")||!parts.every(part=>idPattern.test(part)))errors.push(`${node.id}: invalid condition path`);
   if(["gt","gte","lt","lte"].includes(branch.when.op)&&typeof branch.when.value!=="number")errors.push(`${node.id}: numeric comparison needs a number`);
   if(branch.when.op!=="exists"&&branch.when.value===undefined)errors.push(`${node.id}: comparison value is required`);
   if(branch.when.op==="exists"&&branch.when.value!==undefined)errors.push(`${node.id}: exists takes no value`);
  }
 }
 for(const node of graph.nodes){const incoming=parents.get(node.id)??[];if(node.id===graph.entry&&incoming.length)errors.push(`${node.id}: entry cannot have predecessors`);if(node.id!==graph.entry&&!incoming.length)errors.push(`${node.id}: unreachable node`);if(incoming.length>1&&node.type!=="join"&&node.type!=="end")errors.push(`${node.id}: multiple inputs need an ALL join`);}
 const colors=new Map<string,number>();
 function visit(id:string){if(colors.get(id)===1){errors.push(`${id}: cycle`);return;}if(colors.get(id)===2||!nodes.has(id))return;colors.set(id,1);for(const target of targets(nodes.get(id)!))visit(target);colors.set(id,2);}
 visit(graph.entry);if(colors.size!==nodes.size)errors.push("all nodes must connect to the entry");
 for(const node of graph.nodes){for(const branch of node.cases??[]){const parts=branch.when.path.split(".");if(parts[0]!=="nodes")continue;const referenced=parts[1]??"";const seen=new Set<string>();
  function upstream(id:string):boolean{if(id===node.id)return true;if(seen.has(id)||!nodes.has(id))return false;seen.add(id);return targets(nodes.get(id)!).some(upstream);}
  if(parts.length<3||nodes.get(referenced)?.type!=="task"||referenced===node.id||!upstream(referenced))errors.push(`${node.id}: output must reference an upstream task`);
 }}
 return [...new Set(errors)];
}
