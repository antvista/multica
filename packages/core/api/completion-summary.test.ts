// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "./client";
import { AgentCompletionSummarySchema } from "./schemas";
import { agentCompletionSummaryOptions, completionSummaryKeys } from "../completion-summary/queries";

const client = new ApiClient("https://api.example.test");
const installation = "install-1";
const target = { id: "session-1", installation_id: installation, channel_type: "feishu", chat_id: "chat-1", chat_type: "group", label: "Engineering" };
const delivery = { id: "delivery-1", issue_id: "issue-1", issue_identifier: "MUL-1", status: "failed", title: "Finished", attempts: 1, error: "Timeout", delivered_at: null, created_at: "2026-12-29T10:00:00Z" };
const response = { enabled: true, can_manage: true, available: true, target_id: target.id, targets: [target], last_delivery: delivery };
function respond(body: unknown, status = 200) {
  const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}
afterEach(() => vi.unstubAllGlobals());

describe("completion summary API", () => {
  it("defaults absent capabilities to off and read-only", async () => {
    respond({});
    expect(await client.getAgentCompletionSummary("agent", installation)).toEqual({ enabled: false, can_manage: false, available: false, target_id: null, targets: [], last_delivery: null });
  });
  it("requests the exact channel binding", async () => {
    const fetch = respond(response);
    expect(await client.getAgentCompletionSummary("agent/1", installation)).toEqual(response);
    expect(fetch.mock.calls[0]?.[0]).toBe("https://api.example.test/api/agents/agent%2F1/channels/install-1/completion-summary");
  });
  it("never treats a future status as delivered", () => {
    expect(AgentCompletionSummarySchema.parse({ ...response, last_delivery: { ...delivery, status: "future-success" } }).last_delivery?.status).toBe("unknown");
    expect(AgentCompletionSummarySchema.parse({ ...response, last_delivery: { id: "d", issue_id: "i" } }).last_delivery).toMatchObject({ status: "unknown", attempts: 0, delivered_at: null });
  });
  it.each([null, { enabled: "true" }, { available: 1 }, { targets: [{}] }, { targets: [{ ...target, id: " " }] }, { target_id: "" }, { last_delivery: { ...delivery, attempts: -1 } }, { ...response, targets: [{ ...target, installation_id: "other-installation" }] }])("rejects malformed or foreign-binding responses %j", async (body) => {
    respond(body);
    await expect(client.getAgentCompletionSummary("a", installation)).rejects.toThrow("Invalid completion summary response");
  });
  it("saves an explicit target for only this binding", async () => {
    const fetch = respond(response);
    const input = { enabled: true, target_id: target.id };
    expect(await client.updateAgentCompletionSummary("a/1", installation, input)).toEqual(response);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[0]).toContain("/a%2F1/channels/install-1/completion-summary");
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({ method: "PUT", body: JSON.stringify(input) });
  });
  it("allows disabling only this binding without a target", async () => {
    const fetch = respond({ ...response, enabled: false, target_id: null });
    await client.updateAgentCompletionSummary("a", installation, { enabled: false, target_id: null });
    expect(fetch.mock.calls[0]?.[0]).toContain("/channels/install-1/completion-summary");
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({ body: JSON.stringify({ enabled: false, target_id: null }) });
  });
  it.each([{ enabled: true, target_id: null }, { enabled: true, target_id: " " }])("rejects enabling without a valid target before sending", async (input) => {
    const fetch = respond(response);
    await expect(client.updateAgentCompletionSummary("a", installation, input)).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each([{}, { ...response, enabled: false }, { ...response, target_id: "different" }, { ...response, targets: [{ ...target, installation_id: "other" }] }])("does not silently accept an invalid save acknowledgement", async (body) => {
    respond(body);
    await expect(client.updateAgentCompletionSummary("a", installation, { enabled: true, target_id: target.id })).rejects.toThrow("Invalid completion summary save response");
  });
  it("retries only the requested delivery on the exact binding", async () => {
    const fetch = respond({ ...response, last_delivery: { ...delivery, status: "pending", error: null } });
    const result = await client.retryAgentCompletionSummary("a/1", installation, "delivery-1");
    expect(result.last_delivery?.status).toBe("pending");
    expect(fetch.mock.calls[0]?.[0]).toContain("/a%2F1/channels/install-1/completion-summary/deliveries/delivery-1/retry");
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({ method: "POST" });
  });
  it.each([{}, { ...response, last_delivery: null }, { ...response, last_delivery: { ...delivery, id: "other" } }, { ...response, targets: [{ ...target, installation_id: "other" }] }])("rejects malformed retry acknowledgement", async (body) => {
    respond(body);
    await expect(client.retryAgentCompletionSummary("a", installation, delivery.id)).rejects.toThrow();
  });
  it("does not disguise an older backend 404 as support", async () => {
    respond({ error: "Not found" }, 404);
    await expect(client.getAgentCompletionSummary("a", installation)).rejects.toMatchObject({ status: 404 });
  });
  it("scopes caches by workspace, agent, and channel binding", () => {
    expect(completionSummaryKeys.agent("ws", "a", installation)).toEqual(["completion-summary", "ws", "a", installation]);
    expect(completionSummaryKeys.agent("ws", "a", "other")).not.toEqual(completionSummaryKeys.agent("ws", "a", installation));
    expect(agentCompletionSummaryOptions("ws", "a", installation).retry).toBe(false);
    expect(agentCompletionSummaryOptions("ws", "a", "").enabled).toBe(false);
  });
});
