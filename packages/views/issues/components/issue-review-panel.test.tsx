import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { I18nProvider } from "@multica/core/i18n/react";
import { ApiError } from "@multica/core/api";
import type { Issue } from "@multica/core/types";
import enIssues from "../../locales/en/issues.json";
import enCommon from "../../locales/en/common.json";
import { IssueReviewPanel } from "./issue-review-panel";

const state = vi.hoisted(() => ({ user: { id: "u-1" }, evidence: [] as Record<string, unknown>[], decisions: [] as Record<string, unknown>[], prs: [] as Record<string, unknown>[], api: { listIssuePullRequests: vi.fn(), listIssueEvidence: vi.fn(), listIssueReviewDecisions: vi.fn(), createIssueEvidence: vi.fn(), createIssueReviewDecision: vi.fn() } }));
vi.mock("@multica/core/api", async (original) => ({ ...(await original<typeof import("@multica/core/api")>()), api: state.api }));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));
vi.mock("@multica/core/auth", () => ({ useAuthStore: (selector: (s: { user: { id: string } }) => unknown) => selector({ user: state.user }) }));
vi.mock("@multica/core/workspace/queries", () => ({ memberListOptions: () => ({ queryKey: ["members", "ws-1"], queryFn: async () => [{ id: "m-1", user_id: "u-1", name: "Reviewer" }] }) }));
const evidence = { id: "e-1", sequence: 1, issue_revision: 3, kind: "test_report", source: "ci", reference: "https://example.test/report", version: "a", reviewer_id: "u-1", collected_at: "2026-11-11T00:00:00Z" };
function setup(...revisions: (number | undefined)[]) {
  const revision = revisions.length ? revisions[0] : 3;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={qc}><I18nProvider resources={{ en: { issues: enIssues, common: enCommon } }} locale="en"><IssueReviewPanel issue={{ id: "i-1", revision } as Issue} /></I18nProvider></QueryClientProvider>);
}
beforeEach(() => {
  vi.clearAllMocks();
  state.user = { id: "u-1" }; state.evidence = []; state.decisions = [];
  state.api.listIssueEvidence.mockImplementation(async () => ({ evidence: state.evidence }));
  state.api.listIssueReviewDecisions.mockImplementation(async () => ({ decisions: state.decisions }));
  state.prs = [];
  state.api.listIssuePullRequests.mockImplementation(async () => ({ pull_requests: state.prs, auto_complete: null }));
});
it("automatically opens and focuses the requested evidence without scrolling the app shell", async () => {
  state.evidence = [evidence];
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}><I18nProvider resources={{ en: { issues: enIssues, common: enCommon } }} locale="en"><IssueReviewPanel issue={{ id: "i-1", revision: 3 } as Issue} targetEvidenceId="e-1" /></I18nProvider></QueryClientProvider>);
  await waitFor(() => expect(document.getElementById("evidence-e-1")).toHaveFocus());
  expect(document.querySelector("details")).toHaveAttribute("open");
});
const pr = { id: "pr-1", provider: "github", workspace_id: "ws-1", repo_owner: "acme", repo_name: "widget", number: 7, state: "open", html_url: "https://github.com/acme/widget/pull/7", head_sha: "a".repeat(40), base_ref: "main" };
it("fills a linked PR's exact reference and current commit without editable binding fields", async () => {
  state.prs = [pr]; state.api.createIssueEvidence.mockRejectedValue(new Error("offline")); setup();
  fireEvent.click(screen.getByText("Evidence and review"));
  fireEvent.change(await screen.findByLabelText("Pull request"), { target: { value: "pr-1" } });
  expect(screen.getByLabelText("Version")).toHaveValue(pr.head_sha);
  expect(screen.getByLabelText("Version")).toHaveAttribute("readonly");
  fireEvent.click(screen.getByRole("button", { name: "Submit evidence" }));
  await waitFor(() => expect(state.api.createIssueEvidence).toHaveBeenCalled());
  expect(state.api.createIssueEvidence.mock.calls[0]?.[2]).toMatchObject({ kind: "pull_request", source: "github", reference: pr.html_url, version: pr.head_sha });
});
it("submits the captured target branch with the PR evidence", async () => {
  state.prs = [pr]; state.api.createIssueEvidence.mockRejectedValue(new Error("offline")); setup();
  fireEvent.click(screen.getByText("Evidence and review"));
  fireEvent.change(await screen.findByLabelText("Pull request"), { target: { value: "pr-1" } });
  fireEvent.click(screen.getByRole("button", { name: "Submit evidence" }));
  await waitFor(() => expect(state.api.createIssueEvidence).toHaveBeenCalled());
  expect(state.api.createIssueEvidence.mock.calls[0]?.[2]).toMatchObject({ target_branch: "main" });
});
it("does not carry a PR target into manual evidence after successful submission", async () => {
  state.prs = [pr]; state.api.createIssueEvidence.mockResolvedValue({ id: "saved" }); setup();
  fireEvent.click(screen.getByText("Evidence and review"));
  fireEvent.change(await screen.findByLabelText("Pull request"), { target: { value: "pr-1" } });
  fireEvent.click(screen.getByRole("button", { name: "Submit evidence" }));
  await waitFor(() => expect(screen.getByLabelText("Version")).toHaveValue(""));
  fireEvent.change(screen.getByLabelText("Evidence reference"), { target: { value: "manual-report" } });
  fireEvent.change(screen.getByLabelText("Version"), { target: { value: "v1" } });
  fireEvent.change(screen.getByLabelText("Source"), { target: { value: "CI" } });
  fireEvent.click(screen.getByRole("button", { name: "Submit evidence" }));
  await waitFor(() => expect(state.api.createIssueEvidence).toHaveBeenCalledTimes(2));
  expect(state.api.createIssueEvidence.mock.calls[1]?.[2].target_branch).toBe("");
});
it("blocks a retargeted PR's decision while preserving the original branch", async () => {
  state.prs = [{ ...pr, base_ref: "release" }];
  state.evidence = [{ ...evidence, kind: "pull_request", source: "github", reference: pr.html_url, version: pr.head_sha, target_branch: "main" }]; setup();
  fireEvent.click(screen.getByText("Evidence and review"));
  expect(await screen.findByText("This evidence is outdated. Submit evidence for the current task version.")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Submit decision" })).toBeNull();
});
it("blocks review of a PR's old head without hiding its evidence", async () => {
  state.prs = [{ ...pr, head_sha: "b".repeat(40) }];
  state.evidence = [{ ...evidence, kind: "pull_request", source: "github", reference: pr.html_url, version: pr.head_sha, target_branch: "main" }]; setup();
  fireEvent.click(screen.getByText("Evidence and review"));
  expect(await screen.findByText("This evidence is outdated. Submit evidence for the current task version.")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Submit decision" })).toBeNull();
  expect(screen.getByText(pr.html_url)).toBeInTheDocument();
});
it("does not offer unsupported or missing-head PRs for bound evidence", async () => {
  state.prs = [{ ...pr, head_sha: "" }, { ...pr, id: "pr-2", provider: "gitlab" }]; setup();
  fireEvent.click(screen.getByText("Evidence and review"));
  const select = await screen.findByLabelText("Pull request");
  expect(select.querySelectorAll("option")).toHaveLength(1);
});
it("offers retry for PR loading failure while preserving manual evidence entry", async () => {
  state.api.listIssuePullRequests.mockRejectedValue(new Error("offline")); setup();
  fireEvent.click(screen.getByText("Evidence and review"));
  expect(await screen.findByText("Current pull request commit is unavailable. Refresh before submitting.")).toBeInTheDocument();
  expect(screen.getByLabelText("Evidence reference")).not.toBeDisabled();
  expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
});
it("keeps the originally selected SHA and blocks submit after the PR head advances", async () => {
  state.prs = [pr]; setup(); fireEvent.click(screen.getByText("Evidence and review"));
  fireEvent.change(await screen.findByLabelText("Pull request"), { target: { value: "pr-1" } });
  state.prs = [{ ...pr, head_sha: "b".repeat(40) }];
  const { focusManager } = await import("@tanstack/react-query");
  focusManager.setFocused(false); focusManager.setFocused(true);
  expect(await screen.findByText("Current pull request commit is unavailable. Refresh before submitting.")).toBeInTheDocument();
  expect(screen.getByLabelText("Version")).toHaveValue(pr.head_sha);
  expect(screen.getByRole("button", { name: "Submit evidence" })).toBeDisabled();
});
it("defers review requests until the user opens the section", async () => {
  setup(); expect(state.api.listIssueEvidence).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Evidence and review"));
  expect(await screen.findByText("No evidence submitted yet.")).toBeInTheDocument();
});
it("allows only the designated reviewer to review a current version", async () => {
  state.evidence = [evidence]; state.user = { id: "u-2" }; setup();
  fireEvent.click(screen.getByText("Evidence and review"));
  expect(await screen.findByText("Only the designated reviewer can submit a decision.")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Submit decision" })).toBeNull();
});
it("blocks superseded or stale evidence and unknown issue revisions", async () => {
  state.evidence = [evidence, { ...evidence, id: "e-2", sequence: 2, version: "b" }]; setup(undefined);
  fireEvent.click(screen.getByText("Evidence and review"));
  expect(await screen.findByText("Refresh the task before submitting." )).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Submit decision" })).toBeNull();
});
it("retains decision text and request ID when a failed submission is retried", async () => {
  state.evidence = [evidence]; state.api.createIssueReviewDecision.mockRejectedValueOnce(new Error("offline")).mockImplementationOnce(async (_ws, _issue, input) => { state.decisions = [{ ...input, id: "d-1" }]; return state.decisions[0]; });
  setup(); fireEvent.click(screen.getByText("Evidence and review"));
  fireEvent.change(await screen.findByLabelText("Reason"), { target: { value: "Checked report" } });
  fireEvent.click(screen.getByRole("button", { name: "Submit decision" }));
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  expect(screen.getByLabelText("Reason")).toHaveValue("Checked report");
  fireEvent.click(screen.getByRole("button", { name: "Submit decision" }));
  await waitFor(() => expect(state.api.createIssueReviewDecision).toHaveBeenCalledTimes(2));
  expect(state.api.createIssueReviewDecision.mock.calls[0]?.[2]).toEqual(state.api.createIssueReviewDecision.mock.calls[1]?.[2]);
  expect(await screen.findByText("Checked report")).toBeInTheDocument();
});
it("submits evidence with the user ID and keeps the same payload after failure", async () => {
  state.api.createIssueEvidence.mockRejectedValue(new Error("offline")); setup();
  fireEvent.click(screen.getByText("Evidence and review"));
  fireEvent.change(await screen.findByLabelText("Evidence reference"), { target: { value: "https://example.test/report" } });
  fireEvent.change(screen.getByLabelText("Version"), { target: { value: "head-a" } });
  fireEvent.change(screen.getByLabelText("Source"), { target: { value: "CI" } });
  fireEvent.click(screen.getByRole("button", { name: "Submit evidence" }));
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Submit evidence" }));
  await waitFor(() => expect(state.api.createIssueEvidence).toHaveBeenCalledTimes(2));
  const input = state.api.createIssueEvidence.mock.calls[0]?.[2];
  expect(input).toMatchObject({ reviewer_id: "u-1", issue_revision: 3, version: "head-a" });
  expect(input).toEqual(state.api.createIssueEvidence.mock.calls[1]?.[2]);
});
it("blocks only superseded evidence while allowing the latest one", async () => {
  state.evidence = [evidence, { ...evidence, id: "e-2", sequence: 2, version: "b" }]; setup();
  fireEvent.click(screen.getByText("Evidence and review"));
  expect(await screen.findByText("This evidence is outdated. Submit evidence for the current task version.")).toBeInTheDocument();
  expect(screen.getAllByRole("button", { name: "Submit decision" })).toHaveLength(1);
});
it("renders unsafe references as text and never mislabels unknown conclusions", async () => {
  state.evidence = [{ ...evidence, reference: "javascript:alert(1)" }];
  state.decisions = [{ id: "d-1", evidence_id: "e-1", conclusion: "unknown", reason: "Future result" }];
  setup(); fireEvent.click(screen.getByText("Evidence and review"));
  expect(await screen.findByText("Unknown conclusion")).toBeInTheDocument();
  expect(screen.queryByRole("link")).toBeNull();
  expect(screen.queryByRole("button", { name: "Submit decision" })).toBeNull();
});
it("keeps evidence input when a background list refresh fails", async () => {
  setup(); fireEvent.click(screen.getByText("Evidence and review"));
  fireEvent.change(await screen.findByLabelText("Evidence reference"), { target: { value: "draft-reference" } });
  state.api.listIssueEvidence.mockRejectedValue(new Error("offline"));
  fireEvent(window, new Event("visibilitychange"));
  fireEvent.click(screen.getByText("Evidence and review"));
  fireEvent.click(screen.getByText("Evidence and review"));
  // Trigger a refresh through the actual query lifecycle on focus.
  const { focusManager } = await import("@tanstack/react-query");
  focusManager.setFocused(false); focusManager.setFocused(true);
  expect(await screen.findByRole("button", { name: "Retry" })).toBeInTheDocument();
  expect(screen.getByLabelText("Evidence reference")).toHaveValue("draft-reference");
});
it("shows loading failures with a retry rather than an empty success state", async () => {
  state.api.listIssueEvidence.mockRejectedValue(new ApiError("offline", 503, "Unavailable")); setup();
  fireEvent.click(screen.getByText("Evidence and review"));
  expect(await screen.findByRole("button", { name: "Retry" })).toBeInTheDocument();
  expect(screen.queryByText("No evidence submitted yet.")).toBeNull();
});
