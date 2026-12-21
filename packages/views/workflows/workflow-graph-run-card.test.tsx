import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { I18nProvider } from "@multica/core/i18n/react";
import type { WorkflowGraphRun } from "@multica/core/issue-workflows/graph-schema";
import { starterWorkflowGraph } from "@multica/core/issue-workflows/graph";
import en from "../locales/en/issues.json";
import { WorkflowGraphRunCard } from "./workflow-graph-run-card";
vi.mock("../editor/mermaid-block",()=>({MermaidBlock:({chart}:{chart:string})=><pre>{chart}</pre>}));
it("offers retry only for the failed branch and preserves attempt on action",async()=>{
 const action=vi.fn().mockResolvedValue(undefined);
 const run:WorkflowGraphRun={id:"run",issue_id:"issue",workflow_id:"wf",graph_version:1,owner_id:"owner",revision:7,created_at:"2026-11-24T00:00:00Z",state:{graph:starterWorkflowGraph,input:{priority:"high"},status:"blocked",nodes:{build:{status:"succeeded",attempt:1,output:{artifact:"done"}},review:{status:"failed",attempt:1,error:"missing verification"}}}};
 render(<I18nProvider locale="en" resources={{en:{issues:en}}}><WorkflowGraphRunCard run={run} canManage pending={false} onAction={action} /></I18nProvider>);
 expect(screen.getByText(/^flowchart TD/)).toHaveTextContent("Review · Task · Failed");
 expect(screen.getAllByRole("button",{name:"Retry failed node"})).toHaveLength(1);
 await userEvent.setup().click(screen.getByRole("button",{name:"Retry failed node"}));
 expect(action).toHaveBeenCalledWith({type:"retry",node_id:"review",attempt:1});
 expect(within(screen.getByTestId("graph-node-build")).queryByRole("button")).toBeNull();
});
