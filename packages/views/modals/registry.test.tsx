import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useModalStore } from "@multica/core/modals";
import { ModalRegistry } from "./registry";

const loaded = vi.hoisted(() => new Set<string>());
vi.mock("./create-issue-dialog", () => {
  loaded.add("create-issue");
  return { CreateIssueDialog: ({ initialMode, onClose, data }: { initialMode: string; onClose: () => void; data: Record<string, unknown> | null }) => (
    <button onClick={onClose}>{initialMode}:{String(data?.title ?? "")}</button>
  ) };
});
vi.mock("./create-project", () => { loaded.add("create-project"); return { CreateProjectModal: () => <div>Project form</div> }; });
vi.mock("./create-squad", () => ({ CreateSquadModal: () => null }));
vi.mock("./feedback", () => ({ FeedbackModal: () => null }));
vi.mock("./set-parent-issue", () => ({ SetParentIssueModal: () => null }));
vi.mock("./mark-duplicate-issue", () => ({ MarkDuplicateIssueModal: () => null }));
vi.mock("./add-child-issue", () => ({ AddChildIssueModal: () => null }));
vi.mock("./rename-issue", () => ({ RenameIssueModal: () => null }));
vi.mock("./delete-issue-confirm", () => ({ DeleteIssueConfirmModal: () => null }));
vi.mock("./run-confirm", () => ({ RunConfirmModal: () => null }));
vi.mock("./workflow-handoff", () => ({ WorkflowHandoffModal: () => null }));
vi.mock("./issue-limit-upgrade-dialog", () => ({ IssueLimitUpgradeDialog: () => <div>Quota recovery</div> }));
vi.mock("./loading-dialog", () => ({
  LoadingDialog: () => <div role="status">Loading</div>,
  ChunkLoadErrorDialog: () => <div role="dialog">Unable to load dialog</div>,
}));

afterEach(() => { cleanup(); useModalStore.getState().close(); });

it("defers form modules until opened and preserves create modes, data and close", async () => {
  render(<ModalRegistry />);
  expect(loaded.size).toBe(0);
  expect(screen.getByText("Quota recovery")).toBeInTheDocument();

  await act(async () => { useModalStore.getState().open("create-issue", { title: "Task" }); });
  fireEvent.click(await screen.findByRole("button", { name: "manual:Task" }));
  expect(useModalStore.getState().modal).toBeNull();
  expect(loaded.has("create-project")).toBe(false);

  await act(async () => { useModalStore.getState().open("quick-create-issue", { title: "Agent task" }); });
  expect(await screen.findByRole("button", { name: "agent:Agent task" })).toBeInTheDocument();
  await act(async () => { useModalStore.getState().open("create-project"); });
  expect(await screen.findByText("Project form")).toBeInTheDocument();
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
});
