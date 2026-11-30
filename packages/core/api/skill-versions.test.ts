// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "./client";
import { SkillSchema } from "./schemas";

const client = new ApiClient("https://api.example.test");
const version = { id: "version-1", skill_id: "skill-1", version: 1, name: "Writer", description: "", content: "# Snapshot", files: [{ path: "notes.md", content: "Frozen" }], content_hash: "hash", published_by: "user-1", published_at: "2026-11-27T10:00:00Z", source: null };
function respond(body: unknown, status = 200) {
  const fetch = vi.fn().mockResolvedValue(new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}
afterEach(() => vi.unstubAllGlobals());
describe("skill version API contract", () => {
  it("defaults old skill responses to legacy without inventing a version", () => {
    expect(SkillSchema.parse({ id: "s", workspace_id: "w", name: "Old" })).toMatchObject({ versioning_enabled: false, published_version_id: null });
  });
  it("reads full immutable version snapshots", async () => {
    respond({ versions: [version], published_version_id: version.id, versioning_enabled: true });
    expect(await client.listSkillVersions("skill-1")).toMatchObject({ versions: [version] });
  });
  it("publishes with idempotency and concurrency inputs", async () => {
    const fetch = respond(version);
    const input = { request_id: "43ca373f-c6bb-4fb5-b6c3-b6336aa91e24", expected_updated_at: "2026-11-27T10:00:00Z" };
    expect(await client.publishSkillVersion("skill-1", input)).toEqual(version);
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({ method: "POST", body: JSON.stringify(input) });
  });
  it.each([{}, { ...version, version: "1" }, { ...version, files: [{}] }])("rejects malformed publish success %j", async (body) => {
    respond(body);
    await expect(client.publishSkillVersion("s", { request_id: "43ca373f-c6bb-4fb5-b6c3-b6336aa91e24", expected_updated_at: "2026-11-27T10:00:00Z" })).rejects.toThrow();
  });
  it("does not accept malformed draft save as success", async () => {
    respond({});
    await expect(client.updateSkill("s", { content: "new" })).rejects.toThrow();
  });
  it("rolls back only the published pointer and rejects malformed acknowledgements", async () => {
    const fetch = respond({ published_version_id: version.id });
    expect(await client.setPublishedSkillVersion("s", version.id)).toEqual({ published_version_id: version.id });
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({ method: "POST", body: JSON.stringify({ version_id: version.id }) });
    respond({});
    await expect(client.setPublishedSkillVersion("s", version.id)).rejects.toThrow();
  });
  it("pins and follows with an awaited 204 response", async () => {
    const fetch = respond(null, 204);
    await client.setAgentSkillVersion("a", "s", null);
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({ method: "PUT", body: JSON.stringify({ version_id: null }) });
  });
  it("keeps recorded run evidence independent from current skill details", async () => {
    const body = { supported: true, selection_created_at: "2026-11-27T10:00:00Z", skills: [{ id: "deleted-skill", name: "Frozen", source: null, version_id: version.id, version: 1, content_hash: "hash", status: "prepared", prepared_at: "2026-11-27T10:01:00Z" }], preparations: [{ attempt: 1, dispatched_at: "2026-11-27T10:00:00Z", prepared_at: "2026-11-27T10:01:00Z" }] };
    respond(body);
    expect(await client.getTaskSkillVersions("run")).toEqual(body);
  });
});
