import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import mermaid from "mermaid";
import { starterWorkflowGraph } from "@multica/core/issue-workflows/graph";
import { graphToMermaid, workflowStepsToMermaid } from "@multica/core/issue-workflows/graph-diagram";
import { I18nProvider } from "@multica/core/i18n/react";
import en from "../locales/en/issues.json";
import { WorkflowGraphDiagram } from "./workflow-graph-diagram";
vi.mock("../editor/mermaid-block",()=>({MermaidBlock:({chart,title}:{chart:string;title:string})=><div aria-label={title}><pre>{chart}</pre></div>}));
it("renders execution edges and provides accessible node state labels",()=>{
 render(<I18nProvider locale="en" resources={{en:{issues:en}}}><WorkflowGraphDiagram graph={starterWorkflowGraph} states={{build:{status:"ready",attempt:1}}}/></I18nProvider>);
 expect(screen.getByText(/^flowchart TD/)).toHaveTextContent("input.priority eq");
 expect(screen.getByRole("list",{name:"Execution flow diagram"})).toHaveTextContent("Build");
 expect(screen.getByRole("list",{name:"Execution flow diagram"})).toHaveTextContent("Ready");
});
it("generates Mermaid syntax accepted by the actual parser, including escaped labels",async()=>{
 const graph={...starterWorkflowGraph,nodes:starterWorkflowGraph.nodes.map(node=>({...node,label:'Text "quoted" <tag> [node] # literal'}))};
 mermaid.initialize({startOnLoad:false,securityLevel:"strict"});
 expect(await mermaid.parse(graphToMermaid(graph))).toBeTruthy();
 const configuration=workflowStepsToMermaid([{id:"todo",label:"Todo",next:"new:QA"},{id:"new:QA",label:'QA "verify"',handler:"Reviewer",next:"done",back:"todo"},{id:"done",label:"Done"}],"Next suggestion","Return suggestion");
 expect(await mermaid.parse(configuration.chart)).toBeTruthy();
});
