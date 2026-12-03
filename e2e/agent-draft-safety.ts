export function isolatedDatabaseTarget(raw: string) {
  const url = new URL(raw);
  if (!["postgres:", "postgresql:"].includes(url.protocol) ||
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
    url.pathname !== "/multica_agent_draft_20261202_300" || !url.username || url.hash) {
    throw new Error("Database must be the explicit approved loopback Agent draft database");
  }
  for (const [key, value] of url.searchParams) {
    if (key !== "sslmode" || !["disable", "require", "verify-full"].includes(value)) {
      throw new Error("Database connection overrides are not allowed");
    }
  }
  if (url.searchParams.getAll("sslmode").length > 1) throw new Error("Ambiguous SSL setting");
  return { host: url.hostname, port: url.port || "5432", database: url.pathname.slice(1), user: decodeURIComponent(url.username) };
}

export function assertServiceDatabase(clientUrl: string, serviceUrl: string): void {
  const expected = isolatedDatabaseTarget(clientUrl);
  const actual = isolatedDatabaseTarget(serviceUrl);
  if (JSON.stringify(expected) !== JSON.stringify(actual)) throw new Error("API and test database targets differ");
}

export function assertServiceProof(proof: unknown, health: { pid: number; commit: string; started_at: string }, databaseUrl: string, apiOrigin: string, webOrigin: string, now: number): void {
  if (!proof || typeof proof !== "object") throw new Error("Independent authorized service/database proof is required");
  const value = proof as Record<string, unknown>;
  const verifiedAt = typeof value.verified_at === "string" ? Date.parse(value.verified_at) : NaN;
  const target = isolatedDatabaseTarget(databaseUrl);
  const actual = value.database_target as Record<string, unknown> | undefined;
  if (value.verification !== "authorized-process-database-inspection" ||
    !Number.isInteger(health.pid) || health.pid <= 0 || value.pid !== health.pid ||
    value.commit !== health.commit || value.started_at !== health.started_at ||
    value.api_origin !== apiOrigin || value.web_origin !== webOrigin ||
    !Number.isFinite(verifiedAt) || verifiedAt > now || now - verifiedAt > 10 * 60 * 1000 ||
    !actual || Object.entries(target).some(([key, expected]) => actual[key] !== expected)) {
    throw new Error("Service proof is absent, stale or does not match the current API process and isolated database");
  }
}

export interface ReviewSetupIdentity {
  user: { id: string; created_at: Date | string } | null;
  workspace: { id: string; created_at: Date | string } | null;
  members: { user_id: string; workspace_id: string; role: string }[];
}

export function assertFreshReviewSetup(identity: ReviewSetupIdentity, startedAt: string): void {
  const start = Date.parse(startedAt);
  if (!Number.isFinite(start)) throw new Error("Invalid setup start time");
  for (const resource of [identity.user, identity.workspace]) {
    if (resource && (!resource.id || !Number.isFinite(new Date(resource.created_at).getTime()) || new Date(resource.created_at).getTime() < start)) {
      throw new Error("Refusing recovery of preexisting resources");
    }
  }
  if (identity.workspace && !identity.user) throw new Error("Workspace recovery requires its exact new owner");
  if (identity.members.some(member => member.user_id !== identity.user?.id || member.workspace_id !== identity.workspace?.id || member.role !== "owner") ||
    (identity.workspace && identity.members.length !== 1)) {
    throw new Error("Refusing recovery outside an isolated owner membership");
  }
}
