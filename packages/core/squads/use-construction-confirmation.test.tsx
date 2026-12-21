// @vitest-environment jsdom
import { createElement, type ReactNode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, expect, it, vi } from "vitest";
import { constructionPendingKey, useConstructionConfirmation } from "./use-construction-confirmation";
import { buildTemplateTeamSuggestion } from "./team-suggestion";
import type { SquadConstructionConfirmation, SquadConstructionReceipt } from "./construction";
import type { StorageAdapter } from "../types/storage";

const mocks = vi.hoisted(() => ({ confirm: vi.fn(), receipt: vi.fn() }));
vi.mock("../api", () => ({ api: { confirmSquadConstruction: mocks.confirm, getSquadConstructionReceipt: mocks.receipt } }));
const input = (requestId = "request-1"): SquadConstructionConfirmation => ({
  client_request_id: requestId, scope: { kind: "project", id: "project-1" }, description: "Summary",
  suggestion: buildTemplateTeamSuggestion({ workspace_id: "ws-1", name: "Team", objective: "Goal", constraints: ["read only"], deliverables: ["report"] }, [
    { id: "lead", title: "Lead", responsibility: "Plan", instructions: "Coordinate", deliverables: ["Plan"], acceptance: ["Review"] },
  ]),
});
const receipt = (requestId = "request-1"): SquadConstructionReceipt => ({ squad_id: "built-1", agent_ids: ["new-1"], client_request_id: requestId });
function memoryStorage(): StorageAdapter {
  const values = new Map<string, string>();
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => { values.set(key, value); }, removeItem: (key) => { values.delete(key); } };
}
function setup(storage = memoryStorage()) {
  const onBuilt = vi.fn();
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children);
  const initialProps = { workspaceId: "ws-1", userId: "u-1", active: true, scopeKey: "project:project-1" };
  const hook = renderHook((props) => useConstructionConfirmation({ ...props, onBuilt, storage }), { initialProps, wrapper });
  return { ...hook, onBuilt, storage, initialProps };
}
beforeEach(() => { vi.clearAllMocks(); mocks.confirm.mockRejectedValue(new Error("offline")); });

it("persists only confirmed requests, reopens without automatically submitting, and restores from any scope", async () => {
  const storage = memoryStorage();
  const first = setup(storage);
  expect(storage.getItem(constructionPendingKey("ws-1", "u-1"))).toBeNull();
  await act(async () => { await first.result.current.confirm(input()); });
  expect(first.result.current.status).toBe("failed");
  first.unmount();
  const reopened = setup(storage);
  expect(reopened.result.current.requests).toEqual([input()]);
  expect(mocks.confirm).toHaveBeenCalledTimes(1);
  expect(mocks.receipt).not.toHaveBeenCalled();
  reopened.rerender({ ...reopened.initialProps, scopeKey: "workspace:ws-1" });
  mocks.receipt.mockResolvedValue(receipt());
  await act(async () => { await reopened.result.current.recover(input()); });
  expect(reopened.onBuilt).toHaveBeenCalledWith(receipt());
  expect(storage.getItem(constructionPendingKey("ws-1", "u-1"))).toBeNull();
});
it.each(["scope", "user", "workspace", "inactive", "unmount"])("ignores late committed results after %s changes and retains the old scoped snapshot", async (change) => {
  const hook = setup();
  let resolve!: (value: SquadConstructionReceipt) => void;
  mocks.confirm.mockImplementationOnce(() => new Promise<SquadConstructionReceipt>((done) => { resolve = done; }));
  let pending!: Promise<void>;
  act(() => { pending = hook.result.current.confirm(input()); });
  await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
  if (change === "unmount") hook.unmount();
  else hook.rerender({ ...hook.initialProps,
    ...(change === "scope" ? { scopeKey: "workspace:ws-1" } : {}),
    ...(change === "user" ? { userId: "u-2" } : {}),
    ...(change === "workspace" ? { workspaceId: "ws-2" } : {}),
    ...(change === "inactive" ? { active: false } : {}),
  });
  await act(async () => { resolve(receipt()); await pending; });
  expect(hook.onBuilt).not.toHaveBeenCalled();
  expect(JSON.parse(hook.storage.getItem(constructionPendingKey("ws-1", "u-1"))!)).toEqual([input()]);
  if (change === "user" || change === "workspace") expect(hook.result.current.requests).toEqual([]);
});
it("clears only the completed ID, preserving another request and another user/workspace", async () => {
  const storage = memoryStorage();
  storage.setItem(constructionPendingKey("ws-1", "u-1"), JSON.stringify([input(), input("request-2")]));
  storage.setItem(constructionPendingKey("ws-1", "u-2"), "other-user");
  storage.setItem(constructionPendingKey("ws-2", "u-1"), "other-workspace");
  const hook = setup(storage);
  mocks.receipt.mockResolvedValue(receipt());
  await act(async () => { await hook.result.current.recover(input()); });
  expect(JSON.parse(storage.getItem(constructionPendingKey("ws-1", "u-1"))!)).toEqual([input("request-2")]);
  expect(storage.getItem(constructionPendingKey("ws-1", "u-2"))).toBe("other-user");
  expect(storage.getItem(constructionPendingKey("ws-2", "u-1"))).toBe("other-workspace");
});
it("keeps storage errors visible without treating a committed build as failed", async () => {
  const storage: StorageAdapter = { getItem: () => null, setItem: () => { throw new Error("quota"); }, removeItem: () => { throw new Error("denied"); } };
  const hook = setup(storage);
  mocks.confirm.mockResolvedValue(receipt());
  await act(async () => { await hook.result.current.confirm(input()); });
  expect(hook.result.current.storageFailed).toBe(true);
  expect(hook.result.current.status).toBe("idle");
  expect(hook.onBuilt).toHaveBeenCalledWith(receipt());
});
it("retains exact untrimmed inputs across a reopen and same-ID retry", async () => {
  const storage = memoryStorage();
  const original = input();
  original.suggestion.name = " Team ";
  original.suggestion.roles[0]!.responsibility = " Plan with spaces ";
  const hook = setup(storage);
  await act(async () => { await hook.result.current.confirm(original); });
  hook.unmount();
  const reopened = setup(storage);
  expect(reopened.result.current.requests).toEqual([original]);
  await act(async () => { await reopened.result.current.confirm(reopened.result.current.requests[0]!); });
  expect(mocks.confirm.mock.calls[1]?.[1]).toEqual(mocks.confirm.mock.calls[0]?.[1]);
});
it("blocks synchronous double confirmation before the mutation microtask starts", async () => {
  const hook = setup();
  await act(async () => { await Promise.all([hook.result.current.confirm(input()), hook.result.current.confirm(input())]); });
  expect(mocks.confirm).toHaveBeenCalledTimes(1);
  expect(hook.result.current.requests).toEqual([input()]);
});
it("does not accept a mismatched receipt or clear its request", async () => {
  const hook = setup();
  mocks.confirm.mockResolvedValue(receipt("wrong"));
  await act(async () => { await hook.result.current.confirm(input()); });
  expect(hook.result.current.status).toBe("failed");
  expect(hook.onBuilt).not.toHaveBeenCalled();
  expect(hook.result.current.requests).toEqual([input()]);
});
