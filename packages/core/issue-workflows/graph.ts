import { queryOptions } from "@tanstack/react-query";
import { api } from "../api";
import type { WorkflowGraph } from "./graph-schema";

export const graphKeys = {
  definition: (wsId: string, id: string) => ["workflow-graph", wsId, "definition", id] as const,
  runs: (wsId: string, id: string) => ["workflow-graph", wsId, "runs", id] as const,
};
export function workflowGraphOptions(wsId: string, workflowId: string) {
  return queryOptions({ queryKey: graphKeys.definition(wsId, workflowId), queryFn: () => api.getWorkflowGraph(wsId, workflowId), enabled: Boolean(wsId && workflowId), retry: false, staleTime: 0 });
}
export function workflowGraphRunsOptions(wsId: string, issueId: string) {
  return queryOptions({ queryKey: graphKeys.runs(wsId, issueId), queryFn: () => api.listWorkflowGraphRuns(wsId, issueId), enabled: Boolean(wsId && issueId), retry: false, staleTime: 0, refetchInterval: 5000 });
}
export const starterWorkflowGraph: WorkflowGraph = {
 version: 1, entry: "start", nodes: [
  {id:"start",type:"start",next:["priority"]},
  {id:"priority",type:"condition",cases:[{when:{path:"input.priority",op:"eq",value:"high"},target:"parallel"}],default:"simple"},
  {id:"parallel",type:"fork",next:["build","review"]},
  {id:"build",type:"task",label:"Build",next:["join"]},
  {id:"review",type:"task",label:"Review",next:["join"]},
  {id:"join",type:"join",next:["end"]},
  {id:"simple",type:"task",label:"Simple delivery",next:["end"]},
  {id:"end",type:"end"},
 ],
};
