import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderWithI18n } from "../../test/i18n";
import type { GitLabMergeRequestSnapshot } from "@multica/core/types/vcs";

const mocks = vi.hoisted(() => ({
  getGitLabMergeRequest: vi.fn(), mergeGitLabMergeRequest: vi.fn(), authorizeGitLabMergeRequest: vi.fn(),
  revokeGitLabMergeAuthorization: vi.fn(), listAgents: vi.fn(),
}));
vi.mock("@multica/core/api", () => ({ api: mocks }));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));
import { GitLabMergeDialog } from "./gitlab-merge-dialog";

const SNAPSHOT: GitLabMergeRequestSnapshot = {
  pull_request_id: "pr-1", connection_id: "vcs-1", project_path: "group/subgroup/project", number: 7,
  title: "Fix", url: "https://gitlab.example/group/project/-/merge_requests/7", state: "open",
  source_branch: "feature/fix", target_branch: "main", sha: "head-sha", detailed_merge_status: "mergeable",
  has_conflicts: false, draft: false, blocking_discussions_resolved: true,
  pipeline_status: "success", merge_commit_sha: null, can_merge: true, can_authorize: true, authorization: null,
};

function renderDialog(onClose = vi.fn()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const result = renderWithI18n(<QueryClientProvider client={qc}><GitLabMergeDialog issueId="issue-1" pullRequestId="pr-1" onClose={onClose} /></QueryClientProvider>);
  return { ...result, qc, onClose };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getGitLabMergeRequest.mockResolvedValue(SNAPSHOT);
  mocks.listAgents.mockResolvedValue([{ id: "agent-1", name: "Engineer", archived_at: null }]);
  mocks.mergeGitLabMergeRequest.mockResolvedValue({ ...SNAPSHOT, state: "merged" });
});

describe("GitLabMergeDialog", () => {
  it("merges agent-scoped authorization without an extra one-off authorization action", async () => {
    mocks.getGitLabMergeRequest.mockResolvedValue({ ...SNAPSHOT, authorization_source: "agent" });
    const user = userEvent.setup();
    renderDialog();
    expect(await screen.findByText("This merge is covered by the agent’s persistent permission. GitLab rules still apply.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Authorize agent" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Merge" }));
    await user.click(await screen.findByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(mocks.mergeGitLabMergeRequest).toHaveBeenCalledOnce());
    expect(mocks.authorizeGitLabMergeRequest).not.toHaveBeenCalled();
    expect(mocks.listAgents).not.toHaveBeenCalled();
  });
  it("loads fresh status and merges only after explicit confirmation with default-safe options", async () => {
    const user = userEvent.setup();
    const { onClose } = renderDialog();
    expect(await screen.findByText("feature/fix → main")).toBeVisible();
    expect(screen.getByText("head-sha")).toBeVisible();
    expect(screen.getByText("open · mergeable")).toBeVisible();
    expect(screen.getByText("success")).toBeVisible();
    const checkboxes = screen.getAllByRole("checkbox");
    expect(checkboxes[0]).not.toBeChecked();
    expect(checkboxes[1]).not.toBeChecked();
    await user.click(screen.getByRole("button", { name: "Merge" }));
    expect(mocks.mergeGitLabMergeRequest).not.toHaveBeenCalled();
    expect(await screen.findByRole("alertdialog")).toHaveTextContent("head-sha");
    await user.click(screen.getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(mocks.mergeGitLabMergeRequest).toHaveBeenCalledWith("issue-1", "pr-1", {
      sha: "head-sha", squash: false, remove_source_branch: false,
    }));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(mocks.getGitLabMergeRequest).toHaveBeenCalledWith("issue-1", "pr-1");
  });

  it("shows blocking reasons and never enables merge for conflicts, drafts or unresolved discussions", async () => {
    mocks.getGitLabMergeRequest.mockResolvedValue({ ...SNAPSHOT, can_merge: false, has_conflicts: true, draft: true,
      blocking_discussions_resolved: false, detailed_merge_status: "discussions_not_resolved", pipeline_status: "failed" });
    renderDialog();
    expect(await screen.findByText("Resolve merge conflicts first.")).toBeVisible();
    expect(screen.getByText("This merge request is a draft.")).toBeVisible();
    expect(screen.getByText("Resolve blocking discussions first.")).toBeVisible();
    expect(screen.getByText("failed")).toBeVisible();
    expect(screen.getByRole("button", { name: "Merge" })).toBeDisabled();
  });

  it("does not expose agent authorization for callers without permission", async () => {
    mocks.getGitLabMergeRequest.mockResolvedValue({ ...SNAPSHOT, can_authorize: false });
    renderDialog();
    await screen.findByText("head-sha");
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(mocks.listAgents).not.toHaveBeenCalled();
  });

  it("authorizes the selected agent for SHA/options without merging, then revokes", async () => {
    const user = userEvent.setup();
    const authorized = { ...SNAPSHOT, authorization: {
      sha: "head-sha", agent_id: "agent-1", expires_at: "2026-12-29T13:00:00Z", squash: true, remove_source_branch: false,
    } };
    mocks.authorizeGitLabMergeRequest.mockImplementation(async () => {
      mocks.getGitLabMergeRequest.mockResolvedValue(authorized);
      return authorized;
    });
    mocks.revokeGitLabMergeAuthorization.mockImplementation(async () => { mocks.getGitLabMergeRequest.mockResolvedValue(SNAPSHOT); });
    renderDialog();
    await screen.findByText("head-sha");
    await user.click(screen.getByRole("checkbox", { name: "Squash commits" }));
    await user.click(screen.getByRole("combobox", { name: "Agent" }));
    await user.click(await screen.findByRole("option", { name: "Engineer" }));
    await user.click(screen.getByRole("button", { name: "Authorize agent" }));
    expect(mocks.authorizeGitLabMergeRequest).not.toHaveBeenCalled();
    await user.click(await screen.findByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(mocks.authorizeGitLabMergeRequest).toHaveBeenCalledWith("issue-1", "pr-1", {
      sha: "head-sha", squash: true, remove_source_branch: false, agent_id: "agent-1",
    }));
    expect(mocks.mergeGitLabMergeRequest).not.toHaveBeenCalled();
    await user.click(await screen.findByRole("button", { name: "Revoke authorization" }));
    await waitFor(() => expect(mocks.revokeGitLabMergeAuthorization).toHaveBeenCalledWith("issue-1", "pr-1"));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Revoke authorization" })).toBeNull());
  });

  it("keeps selected options and the dialog open when the server rejects a stale SHA", async () => {
    const user = userEvent.setup();
    mocks.mergeGitLabMergeRequest.mockRejectedValue(new Error("merge request SHA or state changed"));
    const { onClose } = renderDialog();
    await screen.findByText("head-sha");
    await user.click(screen.getByRole("checkbox", { name: "Delete source branch" }));
    await user.click(screen.getByRole("button", { name: "Merge" }));
    await user.click(await screen.findByRole("button", { name: "Confirm" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("SHA or state changed");
    expect(screen.getByRole("checkbox", { name: "Delete source branch" })).toBeChecked();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("keeps merge disabled when an older backend does not support fresh fetch", async () => {
    mocks.getGitLabMergeRequest.mockRejectedValue(new Error("Not found"));
    renderDialog();
    expect(await screen.findByRole("alert")).toHaveTextContent("Not found");
    expect(screen.getByRole("button", { name: "Merge" })).toBeDisabled();
  });
});
