import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { I18nProvider } from "@multica/core/i18n/react";
import { graphKeys, starterWorkflowGraph } from "@multica/core/issue-workflows/graph";
import type { WorkflowGraphRun } from "@multica/core/issue-workflows/graph-schema";
import { memberListOptions } from "@multica/core/workspace/queries";
import en from "../locales/en/issues.json";
import { IssueWorkflowGraphPanel } from "./issue-workflow-graph-panel";
const calls = vi.hoisted(() => ({ listWorkflowGraphRuns: vi.fn(), applyWorkflowGraphAction: vi.fn(), startWorkflowGraphRun: vi.fn() }));
vi.mock("@multica/core/api", () => ({ api: calls }));
vi.mock("../editor/mermaid-block",()=>({MermaidBlock:({chart}:{chart:string})=><pre>{chart}</pre>}));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws" }));
vi.mock("@multica/core/auth", () => ({ useAuthStore: (select: (state: unknown) => unknown) => select({ user: { id: "owner" } }) }));
it("keeps an active run visible even if a newer terminal snapshot is listed first", async () => {
 const qc = new QueryClient({defaultOptions:{queries:{retry:false,staleTime:Infinity}}});
 const active:WorkflowGraphRun={id:"active",issue_id:"issue",workflow_id:"wf",owner_id:"owner",graph_version:1,revision:3,created_at:"2026-11-24T00:00:00Z",state:{graph:starterWorkflowGraph,input:{priority:"high"},status:"active",nodes:{build:{status:"ready",attempt:1},review:{status:"ready",attempt:1}}}};
 const terminal:WorkflowGraphRun={...active,id:"newer",state:{...active.state,status:"succeeded"}};
 const response={runs:[terminal,active]};
 qc.setQueryData(graphKeys.runs("ws","issue"),response);
 qc.setQueryData(memberListOptions("ws").queryKey,[]);
 calls.listWorkflowGraphRuns.mockResolvedValue(response);
 render(<QueryClientProvider client={qc}><I18nProvider locale="en" resources={{en:{issues:en}}}><IssueWorkflowGraphPanel issueId="issue" hasProject /></I18nProvider></QueryClientProvider>);
 await userEvent.setup().click(screen.getByText("Conditional and parallel workflow"));
 expect(await screen.findAllByRole("button",{name:"Begin node"})).toHaveLength(2);
 expect(screen.queryByRole("button",{name:"Start graph run"})).toBeNull();
 expect(calls.startWorkflowGraphRun).not.toHaveBeenCalled();
 qc.clear();
});
it("uses a successful node response immediately while the list refresh is still pending", async () => {
 calls.listWorkflowGraphRuns.mockReset();
 const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
 const ready:WorkflowGraphRun={id:"active",issue_id:"issue",workflow_id:"wf",owner_id:"owner",graph_version:1,revision:3,created_at:"2026-11-24T00:00:00Z",state:{graph:starterWorkflowGraph,input:{priority:"high"},status:"active",nodes:{build:{status:"ready",attempt:1}}}};
 const running:WorkflowGraphRun={...ready,revision:4,state:{...ready.state,nodes:{build:{status:"running",attempt:1}}}};
 qc.setQueryData(graphKeys.runs("ws", "issue"), { runs: [ready] });
 qc.setQueryData(memberListOptions("ws").queryKey, []);
 let release!: (value: {runs:WorkflowGraphRun[]})=>void;
 calls.listWorkflowGraphRuns.mockResolvedValueOnce({runs:[ready]}).mockImplementation(()=>new Promise(resolve=>{release=resolve;}));
 calls.applyWorkflowGraphAction.mockResolvedValue(running);
 render(<QueryClientProvider client={qc}><I18nProvider locale="en" resources={{en:{issues:en}}}><IssueWorkflowGraphPanel issueId="issue" hasProject /></I18nProvider></QueryClientProvider>);
 await userEvent.setup().click(screen.getByText("Conditional and parallel workflow"));
 await waitFor(()=>expect(calls.listWorkflowGraphRuns).toHaveBeenCalledTimes(1));
 await userEvent.setup().click(await screen.findByRole("button",{name:"Begin node"}));
 try {
  expect(await screen.findByRole("textbox",{name:"Build: Node output JSON"})).toBeVisible();
  expect(qc.getQueryData<{runs:WorkflowGraphRun[]}>(graphKeys.runs("ws","issue"))?.runs[0]?.revision).toBe(4);
  expect(screen.queryByRole("button",{name:"Begin node"})).toBeNull();
 } finally {
  await act(async()=>{release?.({runs:[running]});});
  qc.clear();
 }
});
