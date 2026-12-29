import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiError } from "@multica/core/api/client";
import type { AgentCompletionSummary as Summary } from "@multica/core/types/completion-summary";
import { renderWithI18n } from "../../test/i18n";

const mocks = vi.hoisted(() => ({ getAgentCompletionSummary: vi.fn(), updateAgentCompletionSummary: vi.fn(), retryAgentCompletionSummary: vi.fn(), wsId: "ws-1" }));
vi.mock("@multica/core/api", () => ({ api: mocks }));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => mocks.wsId }));
import { AgentCompletionSummary } from "./agent-completion-summary";

const target = { id: "session-1", installation_id: "install-1", channel_type: "lark", chat_id: "chat-1", chat_type: "group", label: "Engineering" };
const response: Summary = { enabled: false, can_manage: true, available: true, target_id: null, targets: [target], last_delivery: null };
const switchName = "Push completion summaries";
function mount(agentId = "agent-1", hasBinding = true) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const tree = (id: string, bound: boolean) => <QueryClientProvider client={qc}><AgentCompletionSummary agentId={id} installationId={target.installation_id} hasBinding={bound} /></QueryClientProvider>;
  const rendered = renderWithI18n(tree(agentId, hasBinding));
  return { qc, ...rendered, changeAgent: (id: string) => rendered.rerender(tree(id, hasBinding)) };
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.wsId = "ws-1";
  mocks.getAgentCompletionSummary.mockResolvedValue(response);
  mocks.updateAgentCompletionSummary.mockImplementation(async (_id, _installationId, input) => {
    const saved = { ...response, ...input };
    mocks.getAgentCompletionSummary.mockResolvedValue(saved);
    return saved;
  });
});

describe("completion summary settings", () => {
  it("starts off, auto-selects a sole target in the draft, and never sends on read or toggle", async () => {
    const user = userEvent.setup();
    const { container, qc } = mount();
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    const control = await screen.findByRole("switch", { name: switchName });
    expect(control).not.toBeChecked();
    expect(screen.getByText("Feishu · Engineering")).toBeVisible();
    expect(container.querySelectorAll('[data-slot="card"]')).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(mocks.updateAgentCompletionSummary).not.toHaveBeenCalled();
    expect(mocks.retryAgentCompletionSummary).not.toHaveBeenCalled();
    await user.click(control);
    expect(control).toBeChecked();
    expect(mocks.updateAgentCompletionSummary).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.updateAgentCompletionSummary).toHaveBeenCalledTimes(1));
    expect(mocks.updateAgentCompletionSummary).toHaveBeenCalledWith("agent-1", "install-1", { enabled: true, target_id: "session-1" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Save" })).toBeDisabled());
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["completion-summary", "ws-1", "agent-1", "install-1"] });
    expect(mocks.retryAgentCompletionSummary).not.toHaveBeenCalled();
  });
  it("requires an explicit choice with multiple targets before one save", async () => {
    mocks.getAgentCompletionSummary.mockResolvedValue({ ...response, targets: [target, { ...target, id: "session-2", channel_type: "lark", label: "Release" }] });
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole("switch", { name: switchName }));
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    await user.click(screen.getByRole("combobox", { name: "Conversation" }));
    await user.click(await screen.findByRole("option", { name: "Feishu · Release" }));
    expect(mocks.updateAgentCompletionSummary).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.updateAgentCompletionSummary).toHaveBeenCalledWith("agent-1", "install-1", { enabled: true, target_id: "session-2" }));
  });
  it("prevents enabling when a bound bot has no verified conversation", async () => {
    mocks.getAgentCompletionSummary.mockResolvedValue({ ...response, available: false, targets: [] });
    mount();
    expect(await screen.findByRole("switch", { name: switchName })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText("Start a conversation with the bot in your connected messaging channel first.")).toBeVisible();
    expect(mocks.updateAgentCompletionSummary).not.toHaveBeenCalled();
  });
  it("adds no settings noise for an unbound agent", async () => {
    mocks.getAgentCompletionSummary.mockResolvedValue({ ...response, available: false, targets: [] });
    const { container } = mount("agent-1", false);
    await waitFor(() => expect(mocks.getAgentCompletionSummary).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });
  it("uses backend can_manage, not general editing permission", async () => {
    mocks.getAgentCompletionSummary.mockResolvedValue({ ...response, enabled: true, target_id: target.id, can_manage: false });
    mount();
    const control = await screen.findByRole("switch", { name: switchName });
    expect(control).toBeChecked();
    expect(control).toHaveAttribute("aria-disabled", "true");
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
  });
  it("keeps the draft after save failure and disables controls while pending", async () => {
    let fail!: (error: Error) => void;
    mocks.updateAgentCompletionSummary.mockImplementation(() => new Promise((_resolve, reject) => { fail = reject; }));
    const user = userEvent.setup();
    mount();
    const control = await screen.findByRole("switch", { name: switchName });
    await user.click(control);
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(control).toHaveAttribute("aria-disabled", "true");
    fail(new Error("Save denied"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Save denied");
    expect(control).toBeChecked();
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
  });
  it("resets draft and errors across agents and workspaces", async () => {
    const user = userEvent.setup();
    const { changeAgent } = mount();
    await user.click(await screen.findByRole("switch", { name: switchName }));
    changeAgent("agent-2");
    expect(await screen.findByRole("switch", { name: switchName })).not.toBeChecked();
    await user.click(screen.getByRole("switch", { name: switchName }));
    mocks.wsId = "ws-2";
    changeAgent("agent-2");
    expect(await screen.findByRole("switch", { name: switchName })).not.toBeChecked();
    expect(mocks.updateAgentCompletionSummary).not.toHaveBeenCalled();
  });
  it("allows disabling a stored setting even when the sender is unavailable", async () => {
    mocks.getAgentCompletionSummary.mockResolvedValue({ ...response, enabled: true, available: false, targets: [], target_id: "old" });
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole("switch", { name: switchName }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.updateAgentCompletionSummary).toHaveBeenCalledWith("agent-1", "install-1", { enabled: false, target_id: null }));
  });
  it("retries a failed delivery only on click and shows actual queued state, error and timestamp", async () => {
    const failed: Summary = { ...response, enabled: true, target_id: target.id, last_delivery: { id: "delivery-1", issue_id: "issue-1", issue_identifier: "MUL-1", title: "Finished", status: "failed", attempts: 1, error: "Timeout", delivered_at: null, created_at: "2026-12-29T10:00:00Z" } };
    mocks.getAgentCompletionSummary.mockResolvedValue(failed);
    mocks.retryAgentCompletionSummary.mockImplementation(async () => {
      const queued = { ...failed, last_delivery: { ...failed.last_delivery!, status: "pending", error: null, attempts: 2 } };
      mocks.getAgentCompletionSummary.mockResolvedValue(queued);
      return queued;
    });
    const user = userEvent.setup();
    mount();
    expect(await screen.findByRole("status")).toHaveTextContent("Failed");
    expect(screen.getByRole("alert")).toHaveTextContent("Timeout");
    expect(screen.getByText("2026-12-29T10:00:00Z")).toBeVisible();
    expect(mocks.retryAgentCompletionSummary).not.toHaveBeenCalled();
    expect(screen.getByText("Retrying may send the summary again if the previous delivery was received.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Retry delivery" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Queued"));
    expect(mocks.retryAgentCompletionSummary).toHaveBeenCalledTimes(1);
    expect(mocks.retryAgentCompletionSummary).toHaveBeenCalledWith("agent-1", "install-1", "delivery-1");
    expect(screen.queryByRole("button", { name: "Retry delivery" })).not.toBeInTheDocument();
    expect(screen.queryByText("Delivered")).not.toBeInTheDocument();
  });
  it("never labels an unknown state as successful or exposes retry", async () => {
    mocks.getAgentCompletionSummary.mockResolvedValue({ ...response, last_delivery: { id: "d", issue_id: "i", issue_identifier: "", title: "", status: "unknown", attempts: 0, error: null, created_at: "", delivered_at: null } });
    mount();
    expect(await screen.findByRole("status")).toHaveTextContent("Unknown status");
    expect(screen.queryByRole("button", { name: "Retry delivery" })).not.toBeInTheDocument();
  });
  it("shows confirmed delivery as successful without retry", async () => {
    mocks.getAgentCompletionSummary.mockResolvedValue({ ...response, last_delivery: { id: "d", issue_id: "i", issue_identifier: "MUL-1", title: "Completed", status: "sent", attempts: 1, error: null, created_at: "2026-12-28T10:00:00Z", delivered_at: "2026-12-28T10:00:01Z" } });
    mount();
    expect(await screen.findByRole("status")).toHaveTextContent("Delivered");
    expect(screen.queryByRole("button", { name: "Retry delivery" })).not.toBeInTheDocument();
  });
  it("selects the only current target when a saved target was retired", async () => {
    mocks.getAgentCompletionSummary.mockResolvedValue({ ...response, target_id: "retired-session" });
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole("switch", { name: switchName }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.updateAgentCompletionSummary).toHaveBeenCalledWith("agent-1", "install-1", { enabled: true, target_id: target.id }));
  });
  it.each(["success", "failure"])("keeps two bindings independent when the first save is %s", async (outcome) => {
    const secondTarget = { ...target, id: "session-2", installation_id: "install-2", channel_type: "wecom", label: "Second chat" };
    const records: Record<string, Summary> = { "install-1": response, "install-2": { ...response, targets: [secondTarget] } };
    mocks.getAgentCompletionSummary.mockImplementation(async (_agent: string, installation: string) => records[installation]);
    mocks.updateAgentCompletionSummary.mockImplementation(async (_agent: string, installation: string, input: { enabled: boolean; target_id: string | null }) => {
      if (installation === "install-1" && outcome === "failure") throw new Error("First binding denied");
      records[installation] = { ...records[installation]!, ...input };
      return records[installation];
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    renderWithI18n(<QueryClientProvider client={qc}>
      <section aria-label="Feishu binding"><AgentCompletionSummary agentId="agent-1" installationId="install-1" /></section>
      <section aria-label="WeCom binding"><AgentCompletionSummary agentId="agent-1" installationId="install-2" /></section>
    </QueryClientProvider>);
    const first = within(screen.getByRole("region", { name: "Feishu binding" }));
    const second = within(screen.getByRole("region", { name: "WeCom binding" }));
    const user = userEvent.setup();
    await user.click(await first.findByRole("switch", { name: switchName }));
    await user.click(first.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.updateAgentCompletionSummary).toHaveBeenCalledWith("agent-1", "install-1", { enabled: true, target_id: "session-1" }));
    if (outcome === "failure") expect(await first.findByRole("alert")).toHaveTextContent("First binding denied");
    expect(await second.findByRole("switch", { name: switchName })).not.toBeChecked();
    expect(second.queryByRole("alert")).not.toBeInTheDocument();
    await user.click(second.getByRole("switch", { name: switchName }));
    await user.click(second.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.updateAgentCompletionSummary).toHaveBeenCalledWith("agent-1", "install-2", { enabled: true, target_id: "session-2" }));
    await waitFor(() => expect(second.getByRole("button", { name: "Save" })).toBeDisabled());
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["completion-summary", "ws-1", "agent-1", "install-2"] });
    expect(first.getByRole("switch", { name: switchName })).toBeChecked();
    expect(second.getByRole("switch", { name: switchName })).toBeChecked();
    await user.click(second.getByRole("switch", { name: switchName }));
    await user.click(second.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.updateAgentCompletionSummary).toHaveBeenCalledWith("agent-1", "install-2", { enabled: false, target_id: null }));
    expect(first.getByRole("switch", { name: switchName })).toBeChecked();
  });
  it("renders an older backend as unsupported, without an enabling control", async () => {
    mocks.getAgentCompletionSummary.mockRejectedValue(new ApiError("Not found", 404, "Not Found"));
    mount();
    expect(await screen.findByText("This backend does not support completion summary push.")).toBeVisible();
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
  });
});
