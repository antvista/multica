import { expect, it } from "vitest";
import { starterWorkflowGraph } from "./graph";
import { graphToMermaid, workflowStepsToMermaid } from "./graph-diagram";
it("generates a configuration diagram from labelled steps without mutating execution definitions",()=>{
 const steps=[{id:"todo",label:"Todo",handler:"Creator",next:"new:QA"},{id:"new:QA",label:'QA "check"',handler:"Reviewer",next:"done",back:"todo"},{id:"done",label:"Done"},{id:"cancelled",label:"Cancelled"}];
 const original=JSON.stringify(steps);
 const result=workflowStepsToMermaid(steps,"Next suggestion","Return suggestion");
 expect(result.problems).toEqual([]);
 expect(result.chart).toContain('s0["Todo · Creator"]');
 expect(result.chart).toContain('s0 --> s1');
 expect(result.chart).toContain('s1 -. "Return suggestion" .-> s0');
 expect(result.chart).not.toContain('s2 --> s3');
 expect(result.chart).not.toContain('"check"');
 expect(JSON.stringify(steps)).toBe(original);
 expect(workflowStepsToMermaid([{id:"todo",label:"Todo",next:"missing"}],"Next","Back").problems).toContain("todo: missing target missing");
 expect(workflowStepsToMermaid([{id:"todo",label:"Todo"},{id:"todo",label:"Duplicate"}],"Next","Back").problems).toContain("duplicate step ID");
});
it("draws labelled conditional edges, fork/join and selected run routes", () => {
 const chart=graphToMermaid(starterWorkflowGraph,{build:{status:"ready",attempt:1},priority:{status:"succeeded",attempt:1,route:["parallel"]}},{condition:"Condition",fork:"Parallel",join:"ALL",task:"Task",start:"Start",end:"End"},{ready:"Ready",succeeded:"Succeeded"},"Default");
 expect(chart).toContain('flowchart TD');
 expect(chart).toContain('input.priority eq');
 expect(chart).toContain('Default');
 expect(chart).toContain('Parallel');
 expect(chart).toContain('ALL');
 expect(chart).toContain('Ready');
 expect(chart).toContain('linkStyle');
});
it("uses generated IDs and escapes node and condition text instead of Mermaid syntax", () => {
 const chart=graphToMermaid({...starterWorkflowGraph,nodes:starterWorkflowGraph.nodes.map(node=>({...node,label:'evil"]\nclick x "javascript:alert(1)"<script>'}))});
 expect(chart).not.toContain('<script>');
 expect(chart).not.toContain('\nclick');
 expect(chart).toContain('n0');
});
