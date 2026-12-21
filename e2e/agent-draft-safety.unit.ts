import { test } from "node:test";
import assert from "node:assert/strict";
import { isolatedDatabaseTarget, assertServiceDatabase, assertFreshReviewSetup, assertServiceProof } from "./agent-draft-safety.ts";

const database = "postgres://test:secret@localhost:5432/multica_agent_draft_20261202_300?sslmode=disable";

test("allows the pinned loopback database and benign SSL setting", () => {
  assert.deepEqual(isolatedDatabaseTarget(database), { host: "localhost", port: "5432", database: "multica_agent_draft_20261202_300", user: "test" });
});

for (const query of ["host=remote.example", "port=5555", "database=business", "user=another", "options=-csearch_path=other", "connectionString=other"]) {
  test(`rejects connection target overrides: ${query.split("=")[0]}`, () => {
    assert.throws(() => isolatedDatabaseTarget(database + "&" + query));
  });
}

test("rejects nonloopback and old acceptance databases", () => {
  assert.throws(() => isolatedDatabaseTarget(database.replace("localhost", "remote.example")));
  assert.throws(() => isolatedDatabaseTarget(database.replace("multica_agent_draft_20261202_300", "multica_review_test_20261111")));
});

test("requires the API process and client to target the exact same approved instance", () => {
  assert.doesNotThrow(() => assertServiceDatabase(database, database));
  assert.throws(() => assertServiceDatabase(database, database.replace(":5432/", ":5433/")));
  assert.throws(() => assertServiceDatabase(database, database.replace("multica_agent_draft_20261202_300", "multica")));
  assert.throws(() => assertServiceDatabase(database, database + "&host=remote.example"));
});

const health = { pid: 123, commit: "a".repeat(40), started_at: "2026-12-03T01:00:00Z" };
const proof = { ...health, api_origin: "http://localhost:8080", web_origin: "http://localhost:3000",
  database_target: { host: "localhost", port: "5432", database: "multica_agent_draft_20261202_300", user: "test" },
  verified_at: "2026-12-03T01:05:00Z", verification: "authorized-process-database-inspection" };

test("requires fresh independently verified proof tied to the serving process", () => {
  const verify = (value: unknown) => assertServiceProof(value, health, database, proof.api_origin, proof.web_origin, Date.parse("2026-12-03T01:06:00Z"));
  assert.doesNotThrow(() => verify(proof));
  assert.throws(() => verify(null));
  assert.throws(() => verify({ ...proof, pid: 999 }));
  assert.throws(() => verify({ ...proof, started_at: "2026-12-03T00:00:00Z" }));
  assert.throws(() => verify({ ...proof, database_target: { ...proof.database_target, port: "5433" } }));
  assert.throws(() => verify({ ...proof, verified_at: "2026-12-02T01:00:00Z" }));
  assert.throws(() => verify({ ...proof, verification: "manifest-only" }));
});

const startedAt = "2026-12-03T01:00:00Z";
const fresh = { user: { id: "test-user", created_at: "2026-12-03T01:01:00Z" }, workspace: { id: "test-ws", created_at: "2026-12-03T01:02:00Z" }, members: [{ user_id: "test-user", workspace_id: "test-ws", role: "owner" }] };

test("permits recovery of a fresh exact setup and code-only failed setup", () => {
  assert.doesNotThrow(() => assertFreshReviewSetup(fresh, startedAt));
  assert.doesNotThrow(() => assertFreshReviewSetup({ user: null, workspace: null, members: [] }, startedAt));
  assert.doesNotThrow(() => assertFreshReviewSetup({ user: fresh.user, workspace: null, members: [] }, startedAt));
});

test("refuses old resources, foreign memberships and invalid recovery time", () => {
  assert.throws(() => assertFreshReviewSetup({ ...fresh, user: { ...fresh.user, created_at: "2026-01-01" } }, startedAt));
  assert.throws(() => assertFreshReviewSetup({ ...fresh, members: [...fresh.members, { user_id: "another", workspace_id: "test-ws", role: "member" }] }, startedAt));
  assert.throws(() => assertFreshReviewSetup({ ...fresh, members: [{ ...fresh.members[0]!, workspace_id: "another-ws" }] }, startedAt));
  assert.throws(() => assertFreshReviewSetup(fresh, "invalid"));
});
