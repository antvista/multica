import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { I18nProvider } from "@multica/core/i18n/react";
import { starterWorkflowGraph } from "@multica/core/issue-workflows/graph";
import type { WorkflowGraph } from "@multica/core/issue-workflows/graph-schema";
import en from "../locales/en/issues.json";
import { WorkflowGraphForm } from "./workflow-graph-form";
function setupForm() {
 const changed=vi.fn(); const validity=vi.fn();
 function Form(){const [graph,setGraph]=useState<WorkflowGraph>(starterWorkflowGraph);return <WorkflowGraphForm graph={graph} disabled={false} onChange={value=>{changed(value);setGraph(value);}} onValidityChange={validity}/>;}
 render(<I18nProvider locale="en" resources={{en:{issues:en}}}><Form/></I18nProvider>);
 return {changed,validity,user:userEvent.setup()};
}
it("keeps an invalid condition draft when a different node changes type",async()=>{
 const {validity,user}=setupForm();
 await user.selectOptions(screen.getByLabelText("Select node"),"priority");
 fireEvent.change(screen.getByLabelText("Comparison value JSON 1"),{target:{value:"not-json"}});
 await user.selectOptions(screen.getByLabelText("Select node"),"simple");
 await user.selectOptions(screen.getByLabelText("Node type"),"join");
 expect(validity).toHaveBeenLastCalledWith(false);
 await user.selectOptions(screen.getByLabelText("Select node"),"priority");
 expect(screen.getByLabelText("Comparison value JSON 1")).toHaveValue("not-json");
});
it("validates a new numeric operator immediately and preserves null values",async()=>{
 const {changed,validity,user}=setupForm();
 await user.selectOptions(screen.getByLabelText("Select node"),"priority");
 await user.selectOptions(screen.getByLabelText("Comparison 1"),"gte");
 expect(validity).toHaveBeenLastCalledWith(false);
 expect(screen.getByLabelText("Comparison value JSON 1")).toHaveAttribute("aria-invalid","true");
 await user.selectOptions(screen.getByLabelText("Comparison 1"),"eq");
 fireEvent.change(screen.getByLabelText("Comparison value JSON 1"),{target:{value:"null"}});
 await user.selectOptions(screen.getByLabelText("Comparison 1"),"ne");
 expect(screen.getByLabelText("Comparison value JSON 1")).toHaveValue("null");
 expect(changed.mock.lastCall?.[0].nodes.find((node:{id:string})=>node.id==="priority").cases[0].when.value).toBeNull();
 expect(validity).toHaveBeenLastCalledWith(true);
});
it("does not remove a node still referenced by incoming routes",async()=>{
 const {changed,user}=setupForm();
 await user.selectOptions(screen.getByLabelText("Select node"),"build");
 expect(screen.getByRole("button",{name:"Remove node"})).toBeDisabled();
 await user.click(screen.getByRole("button",{name:"Remove node"}));
 expect(changed).not.toHaveBeenCalled();
});
it("edits conditions, typed comparison values and parallel branches without JSON editing",async()=>{
 const changed=vi.fn();const validity=vi.fn();
 function Form(){const [graph,setGraph]=useState<WorkflowGraph>(starterWorkflowGraph);return <WorkflowGraphForm graph={graph} disabled={false} onChange={value=>{changed(value);setGraph(value);}} onValidityChange={validity}/>;}
 render(<I18nProvider locale="en" resources={{en:{issues:en}}}><Form/></I18nProvider>);
 await userEvent.setup().selectOptions(screen.getByLabelText("Select node"),"priority");
 fireEvent.change(screen.getByLabelText("Condition field 1"),{target:{value:"input.score"}});
 await userEvent.setup().selectOptions(screen.getByLabelText("Comparison 1"),"gte");
 fireEvent.change(screen.getByLabelText("Comparison value JSON 1"),{target:{value:"10"}});
 expect(changed.mock.lastCall?.[0].nodes.find((node:WorkflowGraph["nodes"][number])=>node.id==="priority").cases[0].when).toEqual({path:"input.score",op:"gte",value:10});
 fireEvent.change(screen.getByLabelText("Comparison value JSON 1"),{target:{value:"not-json"}});
 expect(screen.getByRole("alert")).toHaveTextContent("invalid condition");
 expect(validity).toHaveBeenLastCalledWith(false);
 fireEvent.change(screen.getByLabelText("Comparison value JSON 1"),{target:{value:"15"}});
 expect(validity).toHaveBeenLastCalledWith(true);
 await userEvent.setup().selectOptions(screen.getByLabelText("Select node"),"parallel");
 expect(screen.getByRole("checkbox",{name:"Build"})).toBeChecked();
 await userEvent.setup().click(screen.getByRole("checkbox",{name:"Simple delivery"}));
 expect(changed.mock.lastCall?.[0].nodes.find((node:WorkflowGraph["nodes"][number])=>node.id==="parallel").next).toEqual(["build","review","simple"]);
});
