import { expect, it } from "vitest";
import { starterWorkflowGraph } from "./graph";
import { graphDraftProblems, graphNodeReferences } from "./graph-validation";
it("rejects dangling edges, invalid comparisons and cycles before save or simulation",()=>{
 expect(graphDraftProblems(starterWorkflowGraph)).toEqual([]);
 expect(graphDraftProblems({...starterWorkflowGraph,nodes:starterWorkflowGraph.nodes.filter(node=>node.id!=="build")})).toContain("parallel: missing target build");
 const numeric=structuredClone(starterWorkflowGraph);numeric.nodes[1]!.cases![0]!.when.op="gte";
 expect(graphDraftProblems(numeric)).toContain("priority: numeric comparison needs a number");
 const cyclic=structuredClone(starterWorkflowGraph);cyclic.nodes[3]!.next=["parallel"];
 expect(graphDraftProblems(cyclic).some(error=>error.includes("cycle"))).toBe(true);
});
it("finds incoming edges and node-output references and preserves scalar null",()=>{
 expect(graphNodeReferences(starterWorkflowGraph,"build")).toEqual(["parallel"]);
 const graph=structuredClone(starterWorkflowGraph);graph.nodes[1]!.cases![0]!.when={path:"nodes.build.approved",op:"eq",value:null};
 expect(graphNodeReferences(graph,"build")).toEqual(["priority","parallel"]);
 expect(graphDraftProblems(graph).some(error=>error.includes("upstream"))).toBe(true);
 graph.nodes[1]!.cases![0]!.when={path:"input.approved",op:"eq",value:null};
 expect(graphDraftProblems(graph)).toEqual([]);
});
