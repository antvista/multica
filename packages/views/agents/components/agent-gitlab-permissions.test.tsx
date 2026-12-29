import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { configStore } from "@multica/core/config";
import type { AgentGitLabMergePermission } from "@multica/core/types/vcs";
import { renderWithI18n } from "../../test/i18n";

const mocks = vi.hoisted(() => ({ listVCSConnections: vi.fn(), getAgentGitLabMergePermissions: vi.fn(), updateAgentGitLabMergePermissions: vi.fn(), wsId: "ws-1" }));
vi.mock("@multica/core/api", () => ({ api: mocks }));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => mocks.wsId }));
import { AgentGitLabPermissions } from "./agent-gitlab-permissions";

const connection = { id: "connection-1", provider: "gitlab", account_login: "bot", instance_url: "https://gitlab.example" };
const permission: AgentGitLabMergePermission = { connection_id: "connection-1", project_path: "group/project", target_branches: ["main"], allow_squash: false, allow_remove_source_branch: false };
const response = { permissions: [permission], can_manage: true, available: true };
const branchesLabel = "Target branches";
function DraftEditor() {
  const [value, onChange] = useState<AgentGitLabMergePermission[]>([]);
  return <><AgentGitLabPermissions value={value} onChange={onChange} /><output data-testid="value">{JSON.stringify(value)}</output></>;
}
function mount(node = <AgentGitLabPermissions agentId="agent-1" />) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return { qc, ...renderWithI18n(<QueryClientProvider client={qc}>{node}</QueryClientProvider>) };
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.wsId = "ws-1";
  configStore.getState().setAuthConfig({ allowSignup: true, vcsIntegrationAvailable: true });
  mocks.listVCSConnections.mockResolvedValue({ connections: [connection, { ...connection, id: "forgejo-1", provider: "forgejo", account_login: "forgejo" }], agent_merge_permissions_supported: true, available: true, configured: true, can_manage: true });
  mocks.getAgentGitLabMergePermissions.mockResolvedValue(response);
  mocks.updateAgentGitLabMergePermissions.mockResolvedValue(response);
});

describe("agent GitLab permission configuration", () => {
  it("uses one settings card per scope with aligned fields and separate actions", async () => {
    const { container } = mount();
    const project = await screen.findByRole("textbox", { name: "Project path" });
    expect(screen.getByRole("heading", { name: "Scope 1" })).toBeVisible();
    expect(container.querySelectorAll('[data-slot="card"]')).toHaveLength(1);
    expect(container.querySelector('[data-slot="card"] [data-slot="card"]')).toBeNull();
    expect(project.closest(".scroll-mt-6")).toHaveClass("sm:flex-row", "sm:justify-between");
    expect(screen.getByRole("textbox", { name: branchesLabel })).toHaveAccessibleDescription(
      "Separate names with commas or newlines. Wildcards are not allowed.",
    );
    expect(screen.getByRole("button", { name: "Add scope" }).closest('[data-slot="card"]')).toBeNull();
    expect(screen.getByRole("button", { name: "Save permissions" }).parentElement).toHaveClass("justify-end");
    expect(screen.getAllByRole("switch")).toHaveLength(2);
  });

  it("saves the existing permission flags from the shared switches", async () => {
    const user = userEvent.setup();
    mount();
    const squash = await screen.findByRole("switch", { name: "Allow squash" });
    const removeSource = screen.getByRole("switch", { name: "Allow source branch deletion" });
    expect(squash).not.toBeChecked();
    expect(removeSource).not.toBeChecked();
    await user.click(squash);
    await user.click(removeSource);
    expect(squash).toBeChecked();
    expect(removeSource).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Save permissions" }));
    await waitFor(() => expect(mocks.updateAgentGitLabMergePermissions).toHaveBeenCalledWith("agent-1", [{
      ...permission, allow_squash: true, allow_remove_source_branch: true,
    }]));
  });

  it("starts ungranted and filters connections while accepting exact comma/newline scopes", async () => {
    const user = userEvent.setup();
    mount(<DraftEditor />);
    expect(await screen.findByRole("button", { name: "Add scope" })).toBeVisible();
    expect(screen.getByTestId("value")).toHaveTextContent("[]");
    await user.click(screen.getByRole("button", { name: "Add scope" }));
    await user.click(screen.getByRole("combobox", { name: "Connection" }));
    const option = await screen.findByRole("option", { name: "bot · https://gitlab.example" });
    expect(screen.queryByRole("option", { name: /forgejo/ })).not.toBeInTheDocument();
    await user.click(option);
    fireEvent.change(screen.getByRole("textbox", { name: "Project path" }), { target: { value: "group/project" } });
    fireEvent.change(screen.getByRole("textbox", { name: branchesLabel }), { target: { value: "main, release\nmain\nrelease/1" } });
    expect(JSON.parse(screen.getByTestId("value").textContent!)).toEqual([{ ...permission, target_branches: ["main", "release", "release/1"] }]);
    expect(screen.getAllByRole("switch").every((control) => control.getAttribute("aria-checked") === "false")).toBe(true);
  });

  it("saves the complete group once and revokes with an empty group", async () => {
    const user = userEvent.setup();
    const { qc } = mount();
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    expect(await screen.findByRole("textbox", { name: "Project path" })).toHaveValue("group/project");
    expect(screen.getByRole("button", { name: "Save permissions" })).toBeDisabled();
    fireEvent.change(screen.getByRole("textbox", { name: branchesLabel }), { target: { value: "main, release" } });
    await user.click(screen.getByRole("button", { name: "Save permissions" }));
    await waitFor(() => expect(mocks.updateAgentGitLabMergePermissions).toHaveBeenCalledWith("agent-1", [{ ...permission, target_branches: ["main", "release"] }]));
    await waitFor(() => expect(screen.getByRole("button", { name: "Save permissions" })).toBeDisabled());
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["vcs", "ws-1"] });
    await user.click(screen.getByRole("button", { name: "Remove scope" }));
    await user.click(screen.getByRole("button", { name: "Save permissions" }));
    await waitFor(() => expect(mocks.updateAgentGitLabMergePermissions).toHaveBeenLastCalledWith("agent-1", []));
  });

  it.each(["agent", "workspace"] as const)("drops unsaved permissions after switching %s", async (scope) => {
    function SwitchableEditor() {
      const [switched, setSwitched] = useState(false);
      return <><button onClick={() => { if (scope === "workspace") mocks.wsId = "ws-2"; setSwitched(true); }}>Switch scope</button>
        <AgentGitLabPermissions agentId={switched && scope === "agent" ? "agent-2" : "agent-1"} /></>;
    }
    const user = userEvent.setup();
    mount(<SwitchableEditor />);
    await screen.findByRole("textbox", { name: branchesLabel });
    fireEvent.change(screen.getByRole("textbox", { name: branchesLabel }), { target: { value: "unsaved-old-branch" } });
    expect(screen.getByRole("button", { name: "Save permissions" })).toBeEnabled();
    const next = { ...permission, project_path: "group/next", target_branches: ["next-main"] };
    mocks.getAgentGitLabMergePermissions.mockResolvedValue({ ...response, permissions: [next] });
    await user.click(screen.getByRole("button", { name: "Switch scope" }));
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Project path" })).toHaveValue("group/next"));
    expect(screen.getByRole("textbox", { name: branchesLabel })).toHaveValue("next-main");
    expect(screen.getByRole("button", { name: "Save permissions" })).toBeDisabled();
    expect(mocks.updateAgentGitLabMergePermissions).not.toHaveBeenCalled();
  });

  it("keeps the second scope's branches after removing the first scope", async () => {
    const user = userEvent.setup();
    const second = { ...permission, project_path: "group/second", target_branches: ["release/2", "stable"] };
    mocks.getAgentGitLabMergePermissions.mockResolvedValue({ ...response, permissions: [permission, second] });
    mount();
    await screen.findAllByRole("textbox", { name: branchesLabel });
    expect(screen.getAllByRole("textbox", { name: branchesLabel })[1]).toHaveValue("release/2, stable");
    await user.click(screen.getAllByRole("button", { name: "Remove scope" })[0]!);
    expect(screen.getByRole("textbox", { name: "Project path" })).toHaveValue("group/second");
    expect(screen.getByRole("textbox", { name: branchesLabel })).toHaveValue("release/2, stable");
    await user.click(screen.getByRole("button", { name: "Save permissions" }));
    await waitFor(() => expect(mocks.updateAgentGitLabMergePermissions).toHaveBeenCalledWith("agent-1", [second]));
  });

  it("shows permissions read-only without relying on generic agent edit rights", async () => {
    mocks.getAgentGitLabMergePermissions.mockResolvedValue({ ...response, can_manage: false });
    mount();
    expect(await screen.findByRole("textbox", { name: "Project path" })).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "Connection" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Save permissions" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add scope" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove scope" })).not.toBeInTheDocument();
  });

  it("disallows wildcard scopes and preserves edits after a failed save", async () => {
    const user = userEvent.setup();
    mocks.updateAgentGitLabMergePermissions.mockRejectedValue(new Error("Save failed"));
    mount();
    await screen.findByRole("textbox", { name: branchesLabel });
    fireEvent.change(screen.getByRole("textbox", { name: branchesLabel }), { target: { value: "release/*" } });
    expect(screen.getByRole("button", { name: "Save permissions" })).toBeDisabled();
    fireEvent.change(screen.getByRole("textbox", { name: branchesLabel }), { target: { value: "release/1" } });
    await user.click(screen.getByRole("button", { name: "Save permissions" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Save failed");
    expect(screen.getByRole("textbox", { name: branchesLabel })).toHaveValue("release/1");
  });

  it("does not offer creation controls to a non-admin", async () => {
    mocks.listVCSConnections.mockResolvedValue({ connections: [connection], agent_merge_permissions_supported: true, available: true, configured: true, can_manage: false });
    mount(<DraftEditor />);
    expect(await screen.findByText("Only workspace owners and admins can change these permissions.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Add scope" })).not.toBeInTheDocument();
  });

  it("hides the section on an older backend", async () => {
    mocks.listVCSConnections.mockResolvedValue({ connections: [connection], configured: true, can_manage: true });
    mount();
    await waitFor(() => expect(mocks.listVCSConnections).toHaveBeenCalled());
    expect(screen.queryByText("GitLab merge permissions")).not.toBeInTheDocument();
    expect(mocks.getAgentGitLabMergePermissions).not.toHaveBeenCalled();
  });

  it("does not request VCS data when deployment configuration disables it", () => {
    configStore.getState().setAuthConfig({ allowSignup: true, vcsIntegrationAvailable: false });
    mount();
    expect(mocks.listVCSConnections).not.toHaveBeenCalled();
    expect(screen.queryByText("GitLab merge permissions")).not.toBeInTheDocument();
  });
});
