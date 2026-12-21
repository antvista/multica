import { expect, it } from "vitest";
import { GitHubPullRequestSchema } from "./schemas";

const pr = { id: "pr-1", workspace_id: "ws-1", repo_owner: "acme", repo_name: "widget", number: 7, title: "Review", state: "open", html_url: "https://github.com/acme/widget/pull/7", branch: null, author_login: null, author_avatar_url: null, merged_at: null, closed_at: null, pr_created_at: "2026-11-12T00:00:00Z", pr_updated_at: "2026-11-12T00:00:00Z" };

it("preserves the full current head when supplied", () => {
  const sha = "a".repeat(40);
  expect(GitHubPullRequestSchema.parse({ ...pr, head_sha: sha }).head_sha).toBe(sha);
});
it("keeps old backend PRs without head readable", () => {
  expect(GitHubPullRequestSchema.parse(pr)).toMatchObject({ id: "pr-1", provider: "github" });
  expect(GitHubPullRequestSchema.parse(pr).head_sha).toBeUndefined();
});
it("rejects invalid typed head data", () => {
  expect(GitHubPullRequestSchema.safeParse({ ...pr, head_sha: 123 }).success).toBe(false);
});
