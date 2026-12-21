import { beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { I18nProvider } from "@multica/core/i18n/react";
import { buildTemplateTeamSuggestion, type TeamSuggestion } from "@multica/core/squads";
import enCommon from "../locales/en/common.json";
import enModals from "../locales/en/modals.json";
import { SquadConstructionPanel } from "./squad-construction-panel";

const mocks = vi.hoisted(() => ({ options: vi.fn(), suggest: vi.fn(), confirm: vi.fn(), receipt: vi.fn(), completed: vi.fn() }));
vi.mock("@multica/core/api", () => ({ api: { getSquadConstructionOptions: mocks.options, suggestSquadConstruction: mocks.suggest, confirmSquadConstruction: mocks.confirm, getSquadConstructionReceipt: mocks.receipt } }));
const options = { workspace_id: "ws-1", ai: { available: true, model: "platform-model" }, runtimes: [{ id: "rt-1", name: "Configured runtime", model_ids: [] }], scopes: [{ kind: "workspace", id: "ws-1", name: "Workspace" }], agents: [{ id: "a-1", name: "Lead Agent", runtime_bound: true }, { id: "a-2", name: "Worker Agent", runtime_bound: true }], members: [{ id: "u-1", name: "Human" }] };
function suggestion(): TeamSuggestion {
  return buildTemplateTeamSuggestion({ workspace_id: "ws-1", name: "Team", objective: "Fix login", constraints: [], deliverables: [] }, [
    { id: "lead", title: "Lead", responsibility: "Plan", instructions: "Coordinate", deliverables: ["Plan"], acceptance: ["Review"] },
    { id: "work", title: "Worker", responsibility: "Implement", instructions: "Work", deliverables: ["Evidence"], acceptance: ["Review"] },
  ]);
}
function setup(onApply = vi.fn(), active = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const ui = (isActive: boolean) => <QueryClientProvider client={client}><I18nProvider locale="en" resources={{ en: { modals: enModals, common: enCommon } }}><SquadConstructionPanel workspaceId="ws-1" userId="u-1" active={isActive} onApply={onApply} onBuilt={mocks.completed} /></I18nProvider></QueryClientProvider>;
  return { ...render(ui(active)), ui, onApply };
}
async function generate() {
  await screen.findByRole("option", { name: "Workspace" });
  fireEvent.change(screen.getByLabelText("Construction scope"), { target: { value: "workspace:ws-1" } });
  fireEvent.change(screen.getByLabelText("Team name"), { target: { value: "Team" } });
  fireEvent.change(screen.getByLabelText("Requirements"), { target: { value: "Fix login" } });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Generate template suggestions" })); });
}
function field(name: string, index: number) {
  const value = screen.getAllByLabelText(name)[index];
  if (!value) throw new Error("missing fixture field");
  return value;
}
beforeEach(() => { vi.clearAllMocks(); localStorage.clear(); mocks.options.mockResolvedValue(options); mocks.suggest.mockResolvedValue(suggestion()); mocks.confirm.mockResolvedValue({ squad_id: "built-1", agent_ids: ["new-1"], client_request_id: "unused" }); });

it("keeps generation and application separate and applies the user's mixed-member edits", async () => {
  const { onApply } = setup();
  await generate();
  await waitFor(() => expect(field("Role title", 0)).toHaveValue("Lead"));
  fireEvent.change(field("Role title", 0), { target: { value: "Edited lead" } });
  fireEvent.change(field("Member source", 0), { target: { value: "agent:a-1" } });
  fireEvent.change(field("Member source", 1), { target: { value: "member:u-1" } });
  expect(onApply).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Apply to manual setup" }));
  expect(onApply).toHaveBeenCalledTimes(1);
  expect(onApply.mock.calls[0]?.[0].roles).toMatchObject([{ title: "Edited lead", agent: { kind: "existing_agent", agent_id: "a-1" } }, { agent: { kind: "member", member_id: "u-1" } }]);
  expect(mocks.suggest.mock.calls[0]?.[0]).toMatchObject({ template: "delivery", scope: { kind: "workspace", id: "ws-1" } });
});
it("does not imply that unbound new Agents form a buildable team", async () => {
  setup(); await generate(); await waitFor(() => expect(field("Role title", 0)).toHaveValue("Lead"));
  expect(screen.getByRole("button", { name: "Apply to manual setup" })).toBeDisabled();
  expect(screen.getAllByText("Choose a configured runtime for each new Agent.").length).toBeGreaterThan(0);
  expect(screen.getByRole("button", { name: "Review batch" })).toBeDisabled();
});
it("requires explicit replacement before regenerating an edited plan", async () => {
  setup(); await generate(); await waitFor(() => expect(field("Role title", 0)).toHaveValue("Lead"));
  fireEvent.change(field("Role title", 0), { target: { value: "Edited" } });
  fireEvent.click(screen.getByRole("button", { name: "Generate template suggestions" }));
  expect(mocks.suggest).toHaveBeenCalledTimes(1);
  expect(field("Role title", 0)).toHaveValue("Edited");
  fireEvent.click(screen.getByRole("button", { name: "Replace suggestions" }));
  await waitFor(() => expect(mocks.suggest).toHaveBeenCalledTimes(2));
});
it("retains input and edited suggestions on a generation failure", async () => {
  setup(); await generate(); await waitFor(() => expect(field("Role title", 0)).toHaveValue("Lead"));
  fireEvent.change(field("Role title", 0), { target: { value: "Edited" } });
  mocks.suggest.mockRejectedValueOnce(new Error("offline"));
  fireEvent.click(screen.getByRole("button", { name: "Generate template suggestions" }));
  fireEvent.click(screen.getByRole("button", { name: "Replace suggestions" }));
  expect(await screen.findByText("Unable to generate suggestions. Your inputs have been kept.")).toBeInTheDocument();
  expect(field("Role title", 0)).toHaveValue("Edited");
  expect(screen.getByLabelText("Requirements")).toHaveValue("Fix login");
});
it("shows missing scope without granting ordinary members auxiliary access", async () => {
  mocks.options.mockResolvedValue({ ...options, scopes: [], agents: [], members: [] }); setup();
  expect(await screen.findByText("Suggestions require an administrator or a project/team owner scope. Manual setup remains available.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Generate template suggestions" })).toBeDisabled();
});
it("blocks duplicate Agents and a human leader", async () => {
  setup(); await generate(); await waitFor(() => expect(field("Role title", 0)).toHaveValue("Lead"));
  fireEvent.change(field("Member source", 0), { target: { value: "agent:a-1" } });
  fireEvent.change(field("Member source", 1), { target: { value: "agent:a-1" } });
  expect(screen.getByRole("button", { name: "Apply to manual setup" })).toBeDisabled();
  fireEvent.change(field("Member source", 1), { target: { value: "agent:a-2" } });
  expect(screen.getByRole("button", { name: "Apply to manual setup" })).not.toBeDisabled();
  fireEvent.change(field("Member source", 0), { target: { value: "member:u-1" } });
  expect(screen.getByRole("button", { name: "Apply to manual setup" })).toBeDisabled();
});
it("applies a renamed team and an explicit summary without truncating requirements", async () => {
  const { onApply } = setup(); await generate(); await waitFor(() => expect(field("Role title", 0)).toHaveValue("Lead"));
  fireEvent.change(field("Member source", 0), { target: { value: "agent:a-1" } });
  fireEvent.change(field("Member source", 1), { target: { value: "member:u-1" } });
  fireEvent.change(screen.getByLabelText("Team name"), { target: { value: "Renamed" } });
  fireEvent.change(screen.getByLabelText("Description"), { target: { value: "Summary" } });
  fireEvent.change(screen.getByLabelText("Constraints (one per line)"), { target: { value: "Updated constraint" } });
  fireEvent.click(screen.getByRole("button", { name: "Apply to manual setup" }));
  expect(onApply).toHaveBeenCalledWith(expect.objectContaining({ name: "Renamed", objective: "Fix login", constraints: ["Updated constraint"] }), "Summary");
});
async function reviewNewAgents() {
  await generate();
  await waitFor(() => expect(field("Role title", 0)).toHaveValue("Lead"));
  fireEvent.change(field("Runtime", 0), { target: { value: "rt-1" } });
  fireEvent.change(field("Runtime", 1), { target: { value: "rt-1" } });
  fireEvent.click(screen.getByRole("button", { name: "Review batch" }));
}
it("requires explicit model cost consent and never calls automatically", async () => {
  setup();
  await screen.findByRole("option", { name: "Workspace" });
  fireEvent.change(screen.getByLabelText("Suggestion method"), { target: { value: "model" } });
  expect(mocks.suggest).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Construction scope"), { target: { value: "workspace:ws-1" } });
  fireEvent.change(screen.getByLabelText("Team name"), { target: { value: "Team" } });
  fireEvent.change(screen.getByLabelText("Requirements"), { target: { value: "Goal" } });
  expect(screen.getByRole("button", { name: "Generate model suggestions" })).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox"));
  const modelPlan = suggestion();
  modelPlan.roles = modelPlan.roles.map((role) => ({ ...role, agent: { kind: "new_agent", name: role.title, description: role.responsibility, instructions: role.responsibility, runtime_id: "rt-1", model: "injected-model", skill_ids: ["injected-skill"] } }));
  mocks.suggest.mockResolvedValueOnce({ ...modelPlan, source: "model" });
  fireEvent.click(screen.getByRole("button", { name: "Generate model suggestions" }));
  await waitFor(() => expect(field("Role title", 0)).toHaveValue("Lead"));
  expect(mocks.suggest).toHaveBeenCalledWith(expect.objectContaining({ method: "model", model: "platform-model", acknowledged: true }), expect.any(AbortSignal));
  expect(field("Runtime", 0)).toHaveValue("");
  expect(field("Agent model", 0)).toHaveValue("");
  expect(screen.getByRole("button", { name: "Review batch" })).toBeDisabled();
});
it("reviews explicitly configured new Agents before an atomic build and rejects concurrent clicks", async () => {
  const { onApply } = setup();
  await reviewNewAgents();
  expect(mocks.confirm).not.toHaveBeenCalled();
  expect(localStorage.length).toBe(0);
  let resolve!: (value: unknown) => void;
  mocks.confirm.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
  const button = screen.getByRole("button", { name: "Confirm build" });
  fireEvent.click(button); fireEvent.click(button);
  await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
  const payload = mocks.confirm.mock.calls[0]?.[1];
  expect(payload.suggestion.roles[0].agent).toMatchObject({ runtime_id: "rt-1" });
  expect(payload.suggestion.roles[0].agent.model).toBeUndefined();
  resolve({ squad_id: "built-1", agent_ids: ["new-1"], client_request_id: payload.client_request_id });
  await waitFor(() => expect(mocks.completed).toHaveBeenCalledTimes(1));
  expect(onApply).not.toHaveBeenCalled();
});
it("keeps the exact payload and request ID after response loss, then recovers by GET", async () => {
  setup(); await reviewNewAgents();
  mocks.confirm.mockRejectedValueOnce(new Error("response lost"));
  fireEvent.click(screen.getByRole("button", { name: "Confirm build" }));
  await screen.findByText("Build status is unknown. Recover the receipt or retry the same request.");
  const payload = mocks.confirm.mock.calls[0]?.[1];
  mocks.receipt.mockResolvedValueOnce({ squad_id: "built-1", agent_ids: [], client_request_id: payload.client_request_id });
  fireEvent.click(screen.getByRole("button", { name: "Recover result" }));
  await waitFor(() => expect(mocks.completed).toHaveBeenCalledTimes(1));
  expect(mocks.receipt).toHaveBeenCalledWith("ws-1", payload.client_request_id, expect.any(AbortSignal));
  expect(mocks.confirm).toHaveBeenCalledTimes(1);
});
it("retries the identical request without generating a second team identity", async () => {
  setup(); await reviewNewAgents(); mocks.confirm.mockRejectedValue(new Error("offline"));
  fireEvent.click(screen.getByRole("button", { name: "Confirm build" }));
  await screen.findByText("Build status is unknown. Recover the receipt or retry the same request.");
  fireEvent.click(screen.getByRole("button", { name: "Retry same request" }));
  await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(2));
  expect(mocks.confirm.mock.calls[1]?.[1]).toEqual(mocks.confirm.mock.calls[0]?.[1]);
});
it("requires a new reviewed request after edits and warns that the previous build may exist", async () => {
  setup(); await reviewNewAgents(); mocks.confirm.mockRejectedValue(new Error("offline"));
  fireEvent.click(screen.getByRole("button", { name: "Confirm build" }));
  await screen.findByText("Build status is unknown. Recover the receipt or retry the same request.");
  const first = mocks.confirm.mock.calls[0]?.[1];
  fireEvent.change(field("Role title", 0), { target: { value: "Updated leader" } });
  expect(screen.queryByRole("button", { name: "Confirm build" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Review batch" }));
  expect(screen.getByRole("button", { name: "Recover result" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Confirm build" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Continue with a new request" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm build" }));
  await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(2));
  const second = mocks.confirm.mock.calls[1]?.[1];
  expect(second.client_request_id).not.toBe(first.client_request_id);
  expect(second.suggestion.roles[0].title).toBe("Updated leader");
  expect(JSON.parse(localStorage.getItem(localStorage.key(0)!)!)).toHaveLength(2);
});
it("cancel keeps recovery possible and ignores a late committed result", async () => {
  setup(); await reviewNewAgents();
  let resolve!: (value: unknown) => void;
  mocks.confirm.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm build" }));
  await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
  const payload = mocks.confirm.mock.calls[0]?.[1];
  fireEvent.click(screen.getByRole("button", { name: "Stop waiting" }));
  expect(screen.getByText("Stopped waiting; the server may still have completed the build.")).toBeInTheDocument();
  resolve({ squad_id: "built-1", agent_ids: [], client_request_id: payload.client_request_id });
  await waitFor(() => expect(screen.getByRole("button", { name: "Recover result" })).toBeEnabled());
  expect(mocks.completed).not.toHaveBeenCalled();
  expect(localStorage.length).toBeGreaterThan(0);
});
it("ignores a late response after switching to manual mode", async () => {
  let resolve!: (value: TeamSuggestion) => void;
  mocks.suggest.mockImplementationOnce(() => new Promise<TeamSuggestion>((done) => { resolve = done; }));
  const { rerender, ui, onApply } = setup(); await generate();
  await waitFor(() => expect(mocks.suggest).toHaveBeenCalledTimes(1));
  rerender(ui(false)); resolve(suggestion());
  await waitFor(() => expect(screen.queryByDisplayValue("Lead")).toBeNull());
  expect(onApply).not.toHaveBeenCalled();
});
