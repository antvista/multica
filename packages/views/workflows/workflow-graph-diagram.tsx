"use client";

import { useMemo } from "react";
import { graphToMermaid } from "@multica/core/issue-workflows/graph-diagram";
import type { WorkflowGraph, WorkflowGraphRun } from "@multica/core/issue-workflows/graph-schema";
import { MermaidBlock } from "../editor/mermaid-block";
import { useT } from "../i18n";

export function WorkflowGraphDiagram({graph,states}:{graph:WorkflowGraph;states?:WorkflowGraphRun["state"]["nodes"]}) {
 const {t}=useT("issues");
 const types=t(($)=>$.graph.designer.types,{returnObjects:true});
 const statuses=t(($)=>$.graph.states,{returnObjects:true});
 const title=t(($)=>$.graph.designer.diagram);
 const fallback=t(($)=>$.graph.designer.default_route);
 const chart=useMemo(()=>graphToMermaid(graph,states,types,statuses,fallback),[graph,states,types,statuses,fallback]);
 return <section className="min-w-0 space-y-3">
  <MermaidBlock chart={chart} title={title}/>
  <ul aria-label={title} className="flex flex-wrap gap-2">{graph.nodes.map(node=>{
   const state=states?.[node.id];
   return <li key={node.id} className="rounded-md border bg-background px-2.5 py-1.5 text-caption"><strong>{node.label??node.id}</strong><span className="ml-2 text-muted-foreground">{types[node.type]}{state?` · ${statuses[state.status]}`:""}</span></li>;
  })}</ul>
 </section>;
}
