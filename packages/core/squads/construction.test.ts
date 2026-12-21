import { beforeEach, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";
import { buildTemplateTeamSuggestion } from "./team-suggestion";

const request = { workspace_id: "ws-1", scope: { kind: "project" as const, id: "p-1" }, name: "team", objective: "goal", constraints: [], deliverables: [], template: "delivery" as const, locale: "en" };
const suggestion = buildTemplateTeamSuggestion({ workspace_id: request.workspace_id, name: request.name, objective: request.objective, constraints: request.constraints, deliverables: request.deliverables },  [{ id: "lead", title: "Lead", responsibility: "Plan", instructions: "Coordinate", deliverables: ["Plan"], acceptance: ["Review"] }]);
vi.mock("../platform/workspace-storage", () => ({ getCurrentSlug: () => "workspace-B" }));
const fetchMock = vi.fn();
beforeEach(() => { vi.stubGlobal("fetch", fetchMock); fetchMock.mockReset(); });

it("parses scoped options without supplying invented runtime or model data", async () => {
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ workspace_id: "ws-1", scopes: [{ kind: "project", id: "p-1", name: "Project" }], agents: [{ id: "a-1", name: "Agent", runtime_bound: true }], members: [{ id: "u-1", name: "User" }] })));
  const client = new ApiClient("https://api.test");
  expect(await client.getSquadConstructionOptions("ws-1")).toMatchObject({ scopes: [{ id: "p-1" }], agents: [{ id: "a-1" }] });
  expect(fetchMock.mock.calls[0]?.[1]?.headers).toMatchObject({ "X-Workspace-ID": "ws-1", "X-Workspace-Slug": "" });
});
it("rejects options for a different workspace", async () => {
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ workspace_id: "other", scopes: [], agents: [], members: [] })));
  await expect(new ApiClient("https://api.test").getSquadConstructionOptions("ws-1")).rejects.toThrow();
});
it("retains the matching scoped template response and propagates cancellation", async () => {
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ scope: request.scope, suggestion })));
  const controller = new AbortController();
  expect(await new ApiClient("https://api.test").suggestSquadConstruction(request, controller.signal)).toEqual(suggestion);
  expect(fetchMock.mock.calls[0]?.[1]?.signal).toBe(controller.signal);
  expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body)).toMatchObject({ scope: request.scope, name: "team" });
  expect(fetchMock.mock.calls[0]?.[1]?.headers).toMatchObject({ "X-Workspace-ID": "ws-1", "X-Workspace-Slug": "" });
});
it.each([
  { scope: { kind: "project", id: "other" }, suggestion },
  { scope: request.scope, suggestion: { ...suggestion, workspace_id: "other" } },
  { scope: request.scope, suggestion: { ...suggestion, source: "model" } },
  { scope: request.scope, suggestion: { ...suggestion, owner_id: "someone" } },
])("rejects mismatched or unconfirmed responses", async (value) => {
  fetchMock.mockResolvedValue(new Response(JSON.stringify(value)));
  await expect(new ApiClient("https://api.test").suggestSquadConstruction(request)).rejects.toThrow();
});
it("accepts an explicitly acknowledged model suggestion, not a silent template", async () => {
 fetchMock.mockResolvedValue(new Response(JSON.stringify({scope:request.scope,suggestion:{...suggestion,source:"model"}})));
 expect(await new ApiClient("https://api.test").suggestSquadConstruction({...request,method:"model",model:"platform-model",acknowledged:true})).toMatchObject({source:"model"});
});
it("confirms one explicit construction request and restores its receipt", async () => {
 const result={squad_id:"s-1",agent_ids:["a-1"],client_request_id:"request-1"};
 fetchMock.mockImplementation(async()=>new Response(JSON.stringify(result)));
 const client=new ApiClient("https://api.test");
 expect(await client.confirmSquadConstruction("ws-1",{scope:request.scope,suggestion,description:"Summary",client_request_id:"request-1"})).toEqual(result);
 expect(await client.getSquadConstructionReceipt("ws-1","request-1")).toEqual(result);
 expect(fetchMock.mock.calls[0]?.[1]?.headers).toMatchObject({"X-Workspace-ID":"ws-1","X-Workspace-Slug":""});
});
it("rejects a malformed or different receipt rather than repeating construction", async () => {
 fetchMock.mockResolvedValue(new Response(JSON.stringify({squad_id:"",agent_ids:[],client_request_id:"other"})));
 await expect(new ApiClient("https://api.test").confirmSquadConstruction("ws-1",{scope:request.scope,suggestion,client_request_id:"request-1"})).rejects.toThrow();
 expect(fetchMock).toHaveBeenCalledTimes(1);
});
it("does not claim success or retry automatically on an unsupported old server", async () => {
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: "not found" }), { status: 404 }));
  await expect(new ApiClient("https://api.test").suggestSquadConstruction(request)).rejects.toMatchObject({ status: 404 });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});
