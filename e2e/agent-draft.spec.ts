import { test, expect, _electron as electron, type Page, type TestInfo } from "@playwright/test";
import pg from "pg";
import { readFile, realpath } from "node:fs/promises";
import { resolve, relative, isAbsolute } from "node:path";
import { isolatedDatabaseTarget, assertServiceProof } from "./agent-draft-safety";
import { TestApiClient } from "./fixtures";

const ISOLATED_DATABASE = "multica_agent_draft_20261202_300";

interface DraftAcceptanceScope {
  api: TestApiClient;
  base: string;
  databaseUrl: string;
  workspaceId: string;
  slug: string;
  userId: string;
  headers: Record<string, string>;
}

interface DraftAgent {
  id: string;
  workspace_id: string;
  name: string;
  description: string;
  instructions: string;
  runtime_id: string;
  runtime_bound: boolean;
  status: string;
  skills: unknown[];
}

function loopbackUrl(raw: string | undefined, protocols: string[]): URL {
  if (!raw) throw new Error("Explicit isolated acceptance endpoint is required");
  const url = new URL(raw);
  if (!protocols.includes(url.protocol) || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || url.username || url.password || url.search || url.hash) {
    throw new Error("Acceptance endpoint must be an explicit loopback URL without credentials");
  }
  return url;
}

async function acceptanceEnvironment(page: Page, testInfo: TestInfo) {
  test.skip(process.env.MULTICA_RUN_AGENT_DRAFT_ACCEPTANCE !== "1", "Requires separate isolated Agent draft browser/data acceptance authorization");
  const apiUrl = loopbackUrl(process.env.NEXT_PUBLIC_API_URL, ["http:", "https:"]);
  const webUrl = loopbackUrl(process.env.PLAYWRIGHT_BASE_URL, ["http:", "https:"]);
  expect(apiUrl.pathname).toBe("/");
  expect(webUrl.pathname).toBe("/");
  expect(testInfo.project.use.baseURL).toBe(process.env.PLAYWRIGHT_BASE_URL);
  const expectedCommit = process.env.MULTICA_AGENT_DRAFT_ACCEPTANCE_COMMIT;
  if (!expectedCommit || !/^[a-f0-9]{40}$/.test(expectedCommit)) {
    throw new Error("Explicit authorized full API source commit is required");
  }
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("Explicit isolated DATABASE_URL is required");
  isolatedDatabaseTarget(databaseUrl);
  const proofFile = process.env.MULTICA_AGENT_DRAFT_SERVICE_PROOF;
  if (!proofFile) throw new Error("Independent authorized API process/database inspection proof is required before any fixture writes");
  const root = await realpath(process.cwd());
  const proofPath = await realpath(resolve(root, proofFile));
  const proofRelative = relative(root, proofPath);
  if (proofRelative.startsWith("..") || isAbsolute(proofRelative)) throw new Error("Proof must be supplied inside this isolated worktree");
  const proof: unknown = JSON.parse(await readFile(proofPath, "utf8"));
  const health = await page.request.get(`${apiUrl.origin}/health`, { maxRedirects: 0 });
  expect(health.ok()).toBeTruthy();
  const live = await health.json() as { pid: number; commit: string; started_at: string };
  expect(live.commit).toBe(expectedCommit);
  assertServiceProof(proof, live, databaseUrl, apiUrl.origin, webUrl.origin, Date.now());
  const client = new pg.Client(databaseUrl);
  await client.connect();
  try {
    await client.query("BEGIN READ ONLY");
    expect((await client.query("SELECT current_database() AS name")).rows[0].name).toBe(ISOLATED_DATABASE);
    await client.query("ROLLBACK");
  } finally {
    await client.end();
  }
  return { base: apiUrl.origin, databaseUrl };
}

async function executionSnapshot(scope: DraftAcceptanceScope) {
  const client = new pg.Client(scope.databaseUrl);
  await client.connect();
  try {
    await client.query("BEGIN READ ONLY");
    await client.query("SET LOCAL statement_timeout = 5000");
    const identity = await client.query(
      `SELECT w.slug FROM workspace w JOIN member m ON m.workspace_id=w.id WHERE w.id=$1 AND m.user_id=$2`,
      [scope.workspaceId, scope.userId],
    );
    expect(identity.rows).toEqual([{ slug: scope.slug }]);
    const result = await client.query(`SELECT
      (SELECT count(*)::int FROM agent WHERE workspace_id=$1) AS agents,
      (SELECT count(*)::int FROM agent WHERE workspace_id=$1 AND kind='system') AS builder_agents,
      (SELECT count(*)::int FROM agent_runtime WHERE workspace_id=$1) AS runtimes,
      (SELECT count(*)::int FROM agent_skill s JOIN agent a ON a.id=s.agent_id WHERE a.workspace_id=$1) AS skill_bindings,
      (SELECT count(*)::int FROM agent_task_queue t JOIN agent a ON a.id=t.agent_id WHERE a.workspace_id=$1) AS tasks,
      (SELECT count(*)::int FROM chat_session WHERE workspace_id=$1) AS sessions,
      (SELECT count(*)::int FROM chat_message m JOIN chat_session s ON s.id=m.chat_session_id WHERE s.workspace_id=$1) AS messages`,
    [scope.workspaceId]);
    await client.query("ROLLBACK");
    return result.rows[0] as Record<string, number>;
  } finally {
    await client.end();
  }
}

type SetupFault = "send-code" | "verify-code" | "workspace";

async function isolatedCase(page: Page, testInfo: TestInfo, runCase: (scope: DraftAcceptanceScope) => Promise<void>, fault?: SetupFault) {
  const environment = await acceptanceEnvironment(page, testInfo);
  const run = crypto.randomUUID();
  const email = `e2e-review-${run}@multica.ai`;
  const slug = `e2e-review-${run}`;
  let injected = 0;
  let upstreamStatus: number | undefined;
  const faultMessage = fault === "send-code" ? "send-code failed: 503" : `B2 injected ${fault} response interrupted`;
  const request: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const body = typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : null;
    const faultPath = fault === "workspace" ? "/api/workspaces" : `/auth/${fault}`;
    const matches = fault && url.origin === environment.base && init?.method === "POST" &&
      url.pathname === faultPath && (fault === "workspace" ? body?.slug === slug : body?.email === email);
    const response = await fetch(input, init);
    if (!matches) return response;
    expect(injected, "Only one exact setup request may be faulted").toBe(0);
    expect(response.ok, "Upstream setup must actually succeed before the injected failure").toBeTruthy();
    upstreamStatus = response.status;
    injected += 1;
    await response.arrayBuffer();
    if (fault === "send-code") return new Response(JSON.stringify({ error: "B2 simulated send-code failure" }), { status: 503 });
    return new Response(new ReadableStream({ start(controller) { controller.error(new Error(faultMessage)); } }), { status: response.status });
  };
  const api = new TestApiClient(request);
  const baseline = new pg.Client(environment.databaseUrl);
  await baseline.connect();
  let startedAt: string;
  try {
    await baseline.query("BEGIN READ ONLY");
    const result = await baseline.query(`SELECT now()::text AS started_at,
      (SELECT count(*)::int FROM "user" WHERE email=$1) AS users,
      (SELECT count(*)::int FROM verification_code WHERE email=$1) AS codes,
      (SELECT count(*)::int FROM workspace WHERE slug=$2) AS workspaces`, [email, slug]);
    expect(result.rows[0]).toMatchObject({ users: 0, codes: 0, workspaces: 0 });
    startedAt = result.rows[0].started_at;
    await baseline.query("ROLLBACK");
  } finally { await baseline.end(); }
  let userId: string | undefined;
  let workspaceId: string | undefined;
  const failures: unknown[] = [];
  const attempt = async (action: () => Promise<unknown>) => {
    try { await action(); } catch (error) { failures.push(error); }
  };
  try {
    const auth = await api.loginNewReviewAccount(email, "Agent Draft Acceptance");
    userId = auth.user.id;
    expect(await api.getWorkspaces()).toEqual([]);
    const workspace = await api.createReviewWorkspace("Isolated Agent Draft Acceptance", `e2e-review-${run}`);
    workspaceId = workspace.id;
    await api.markUserOnboarded();
    const token = api.getToken();
    expect(token).toBeTruthy();
    await page.context().addCookies([{ name: "multica-locale", value: "en", url: process.env.PLAYWRIGHT_BASE_URL! }]);
    await page.addInitScript(value => {
      localStorage.setItem("multica_token", value);
      localStorage.setItem("multica:chat:isOpen", "false");
    }, token!);
    await runCase({ ...environment, api, workspaceId: workspace.id, slug: workspace.slug, userId: auth.user.id,
      headers: { Authorization: `Bearer ${token}`, "X-Workspace-ID": workspace.id } });
  } catch (error) {
    if (fault && error instanceof Error && error.message === faultMessage) {
      await attempt(async () => {
        expect(injected).toBe(1);
        expect(upstreamStatus).toBe(fault === "workspace" ? 201 : 200);
        expect(userId).toEqual(fault === "workspace" ? expect.any(String) : undefined);
        expect(workspaceId).toBeUndefined();
        const client = new pg.Client(environment.databaseUrl);
        await client.connect();
        try {
          await client.query("BEGIN READ ONLY");
          const result = await client.query(`SELECT
            (SELECT count(*)::int FROM "user" WHERE email=$1) AS users,
            (SELECT count(*)::int FROM verification_code WHERE email=$1) AS codes,
            (SELECT count(*)::int FROM workspace WHERE slug=$2) AS workspaces,
            (SELECT count(*)::int FROM member m JOIN workspace w ON w.id=m.workspace_id WHERE w.slug=$2) AS members`, [email, slug]);
          const beforeCleanup = result.rows[0];
          await client.query("ROLLBACK");
          expect(beforeCleanup).toEqual(fault === "send-code"
            ? { users: 0, codes: 1, workspaces: 0, members: 0 }
            : fault === "verify-code" ? { users: 1, codes: 1, workspaces: 0, members: 0 }
              : { users: 1, codes: 0, workspaces: 1, members: 1 });
          await testInfo.attach("setup-failure-before-cleanup", {
            body: JSON.stringify({ fault, injected, upstreamStatus, surfacedError: error.message, beforeCleanup }), contentType: "application/json",
          });
        } finally { await client.end(); }
      });
    } else {
      failures.push(error);
    }
  } finally {
    await attempt(() => page.close());
    let recovered = false;
    await attempt(async () => {
      const identity = await api.recoverAgentDraftSetup(email, slug, startedAt);
      userId = identity.userId;
      workspaceId = identity.workspaceId;
      recovered = true;
      if (fault && injected === 1) {
        expect(identity).toEqual({
          userId: fault === "send-code" ? undefined : expect.any(String),
          workspaceId: fault === "workspace" ? expect.any(String) : undefined,
        });
      }
    });
    let agentIds: string[] = [];
    let sessionIds: string[] = [];
    if (workspaceId) await attempt(async () => {
      const client = new pg.Client(environment.databaseUrl);
      await client.connect();
      try {
        await client.query("BEGIN READ ONLY");
        agentIds = (await client.query<{ id: string }>("SELECT id FROM agent WHERE workspace_id=$1", [workspaceId])).rows.map(row => row.id);
        sessionIds = (await client.query<{ id: string }>("SELECT id FROM chat_session WHERE workspace_id=$1", [workspaceId])).rows.map(row => row.id);
        await client.query("ROLLBACK");
      } finally { await client.end(); }
    });
    if (recovered && workspaceId) await attempt(() => api.cleanupReviewWorkspace());
    if (recovered) await attempt(() => api.cleanupAgentDraftSetupAccount(email, startedAt));
    if (recovered) {
      await attempt(async () => {
        const client = new pg.Client(environment.databaseUrl);
        await client.connect();
        try {
          await client.query("BEGIN READ ONLY");
          const result = await client.query(`SELECT
            (SELECT count(*)::int FROM workspace WHERE id=$1) AS workspaces,
            (SELECT count(*)::int FROM "user" WHERE id=$2) AS users,
            (SELECT count(*)::int FROM agent WHERE workspace_id=$1) AS agents,
            (SELECT count(*)::int FROM agent_runtime WHERE workspace_id=$1) AS runtimes,
            (SELECT count(*)::int FROM chat_session WHERE workspace_id=$1) AS sessions,
            (SELECT count(*)::int FROM agent_task_queue WHERE agent_id=ANY($3::uuid[])) AS tasks,
            (SELECT count(*)::int FROM agent_skill WHERE agent_id=ANY($3::uuid[])) AS skill_bindings,
            (SELECT count(*)::int FROM chat_message WHERE chat_session_id=ANY($4::uuid[])) AS messages,
            (SELECT count(*)::int FROM verification_code WHERE email=$5) AS codes`,
          [workspaceId ?? null, userId ?? null, agentIds, sessionIds, email]);
          await client.query("ROLLBACK");
          expect(result.rows[0]).toEqual({ workspaces: 0, users: 0, agents: 0, runtimes: 0, sessions: 0, tasks: 0, skill_bindings: 0, messages: 0, codes: 0 });
          if (fault) await testInfo.attach("setup-failure-after-cleanup", {
            body: JSON.stringify({ fault, recoveredUser: Boolean(userId), recoveredWorkspace: Boolean(workspaceId), counts: result.rows[0] }), contentType: "application/json",
          });
        } finally {
          await client.end();
        }
      });
    }
  }
  if (failures.length) throw new AggregateError(failures, `Agent draft acceptance or exact fixture cleanup failed:\n${failures.map(error => error instanceof Error ? error.message : String(error)).join("\n")}`);
}

async function readAgent(page: Page, scope: DraftAcceptanceScope, id: string): Promise<DraftAgent> {
  const response = await page.request.get(`${scope.base}/api/agents/${id}`, { headers: scope.headers });
  expect(response.ok()).toBeTruthy();
  return response.json();
}

async function fillDraft(page: Page, scope: DraftAcceptanceScope, name: string) {
  await page.goto(`/${scope.slug}/agents/new`);
  await page.getByRole("button", { name: "Configure first, save a draft", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/${scope.slug}/agents/new/manual\\?mode=draft$`));
  await page.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await page.getByRole("textbox", { name: "Description", exact: true }).fill("Isolated configuration only");
  await page.getByRole("textbox", { name: "Instructions", exact: true }).fill("Read-only design. No execution is authorized.");
  await expect(page.getByRole("textbox")).toHaveCount(3);
  await expect(page.getByRole("radiogroup")).toHaveCount(0);
}

test("unbound Agent draft saves and chat refusal has no execution writes", async ({ page }, testInfo) => {
  await isolatedCase(page, testInfo, async scope => {
    const before = await executionSnapshot(scope);
    expect(before).toEqual({ agents: 0, builder_agents: 0, runtimes: 0, skill_bindings: 0, tasks: 0, sessions: 0, messages: 0 });
    const name = `Draft Engineer ${crypto.randomUUID()}`;
    await fillDraft(page, scope, name);
    const saved = page.waitForResponse(response => new URL(response.url()).pathname === "/api/agents" && response.request().method() === "POST");
    await page.getByRole("button", { name: "Save draft", exact: true }).click();
    const response = await saved;
    expect(response.status()).toBe(201);
    expect(response.request().postDataJSON()).toEqual({ name, description: "Isolated configuration only",
      instructions: "Read-only design. No execution is authorized.", save_as_draft: true, permission_mode: "private" });
    const agent = await response.json() as DraftAgent;
    expect(agent.id).toEqual(expect.any(String));
    expect(agent.id).not.toBe("");
    expect(agent).toMatchObject({ workspace_id: scope.workspaceId, runtime_id: "", runtime_bound: false,
      status: "offline", owner_id: scope.userId, permission_mode: "private", skills: [] });
    await expect(page).toHaveURL(new RegExp(`/${scope.slug}/agents/${agent.id}$`));
    await expect(page.getByText("This agent kept its configuration and history, but needs a runtime before it can run.", { exact: true })).toBeVisible();
    expect(await readAgent(page, scope, agent.id)).toMatchObject({ name, description: agent.description, instructions: agent.instructions, runtime_id: "", skills: [] });
    const afterSave = await executionSnapshot(scope);
    expect(afterSave).toEqual({ ...before, agents: 1 });
    const sessionResponse = await page.request.post(`${scope.base}/api/chat/sessions`, {
      headers: scope.headers, data: { agent_id: agent.id, title: "Blocked draft send" },
    });
    expect(sessionResponse.status()).toBe(201);
    const session = await sessionResponse.json() as { id: string };
    const readSession = async () => {
      const current = await page.request.get(`${scope.base}/api/chat/sessions/${session.id}`, { headers: scope.headers });
      expect(current.ok()).toBeTruthy();
      return current.json();
    };
    const sessionBefore = await readSession();
    const beforeSend = await executionSnapshot(scope);
    const blocked = await page.request.post(`${scope.base}/api/chat/sessions/${session.id}/messages`, { headers: scope.headers, data: { content: "Must not execute" } });
    expect(blocked.status()).toBe(409);
    expect(await blocked.json()).toMatchObject({ reason_code: "agent_runtime_required" });
    expect(await executionSnapshot(scope)).toEqual(beforeSend);
    expect((await readSession()).updated_at).toBe(sessionBefore.updated_at);
    const messages = await page.request.get(`${scope.base}/api/chat/sessions/${session.id}/messages`, { headers: scope.headers });
    expect(messages.ok()).toBeTruthy();
    expect(await messages.json()).toEqual([]);
    await testInfo.attach("draft-save-and-refusal", { body: JSON.stringify({ before, afterSave, beforeSend }), contentType: "application/json" });
  });
});

test("binding a saved draft to an unconnected test runtime creates no run", async ({ page }, testInfo) => {
  test.skip(process.env.MULTICA_AGENT_DRAFT_BINDING_FIXTURES !== "1", "Requires additional approval for one unconnected runtime fixture in the isolated workspace");
  await isolatedCase(page, testInfo, async scope => {
    const create = await page.request.post(`${scope.base}/api/agents`, { headers: scope.headers,
      data: { name: "Bind-only draft", save_as_draft: true, instructions: "Read-only design" } });
    expect(create.status()).toBe(201);
    const agent = await create.json() as DraftAgent;
    expect(agent).toMatchObject({ runtime_id: "", runtime_bound: false, status: "offline" });
    const runtimeId = await scope.api.seedRuntime("Unconnected Agent draft binding fixture");
    const client = new pg.Client(scope.databaseUrl);
    await client.connect();
    try {
      await client.query("BEGIN READ ONLY");
      const runtime = await client.query("SELECT workspace_id, owner_id, daemon_id FROM agent_runtime WHERE id=$1", [runtimeId]);
      expect(runtime.rows).toEqual([{ workspace_id: scope.workspaceId, owner_id: scope.userId, daemon_id: null }]);
      await client.query("ROLLBACK");
    } finally { await client.end(); }
    const beforeBind = await executionSnapshot(scope);
    const bound = await page.request.put(`${scope.base}/api/agents/${agent.id}`, { headers: scope.headers, data: { runtime_id: runtimeId } });
    expect(bound.ok()).toBeTruthy();
    expect(await readAgent(page, scope, agent.id)).toMatchObject({ runtime_id: runtimeId, runtime_bound: true, instructions: "Read-only design", skills: [] });
    expect(await executionSnapshot(scope)).toEqual(beforeBind);
  });
});

test("old-server HTTP refusal keeps the draft form without a fallback POST", async ({ page }, testInfo) => {
  await isolatedCase(page, testInfo, async scope => {
    const before = await executionSnapshot(scope);
    await fillDraft(page, scope, "Preserved draft");
    let posts = 0;
    await page.route("**/api/agents*", async route => {
      if (new URL(route.request().url()).pathname !== "/api/agents" || route.request().method() !== "POST") return route.continue();
      posts += 1;
      expect(route.request().postDataJSON().runtime_id).toBeUndefined();
      await route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: "runtime_id is required" }) });
    });
    await page.getByRole("button", { name: "Save draft", exact: true }).click();
    const formError = page.getByRole("alert").filter({ hasText: /^runtime_id is required$/ });
    await expect(formError).toHaveCount(1);
    await expect(formError).toBeVisible();
    await expect(formError).toHaveText("runtime_id is required");
    await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("Preserved draft");
    await expect(page.getByRole("button", { name: "Save draft", exact: true })).toBeEnabled();
    await expect(page).toHaveURL(new RegExp(`/${scope.slug}/agents/new/manual\\?mode=draft$`));
    expect(posts).toBe(1);
    expect(await executionSnapshot(scope)).toEqual(before);
  });
});

for (const fault of ["send-code", "verify-code", "workspace"] as const) {
  test(`setup ${fault} failure is surfaced and exact fixtures are cleaned`, async ({ page }, testInfo) => {
    test.skip(process.env.MULTICA_AGENT_DRAFT_SETUP_FAULTS !== "1", "Requires separate B2 bounded setup fault injection and cleanup authorization");
    await isolatedCase(page, testInfo, async () => {
      throw new Error("Setup unexpectedly completed instead of surfacing the injected fault");
    }, fault);
  });
}

test("isolated Desktop draft restores across tabs, saves offline and preserves rejected input", async ({ page }, testInfo) => {
  test.skip(process.env.MULTICA_RUN_DESKTOP_DRAFT_ACCEPTANCE !== "1", "Requires separate actual Electron/window/services/data cleanup approval");
  const root = process.env.MULTICA_DESKTOP_ACCEPTANCE_ROOT;
  const executable = process.env.MULTICA_DESKTOP_ACCEPTANCE_EXECUTABLE;
  if (!root || !executable) throw new Error("Explicit prepared Desktop root and installed Electron executable are required");
  const workspace = await realpath(process.cwd());
  const actualRoot = await realpath(root);
  expect(actualRoot).toBe(root);
  expect(relative(resolve(workspace, ".multica/desktop-acceptance"), actualRoot)).toMatch(/^run-[a-zA-Z0-9-]+$/);
  expect(relative(workspace, await realpath(executable)).startsWith("..")).toBe(false);
  await isolatedCase(page, testInfo, async scope => {
    const before = await executionSnapshot(scope);
    expect(before).toEqual({ agents: 0, builder_agents: 0, runtimes: 0, skill_bindings: 0, tasks: 0, sessions: 0, messages: 0 });
    const app = await electron.launch({ executablePath: executable, args: [resolve(workspace, "apps/desktop/out/main/index.js"), "--lang=en"],
      cwd: resolve(workspace, "apps/desktop"), env: {
        PATH: process.env.PATH!, HOME: resolve(root, "home"), TMPDIR: resolve(root, "temp"),
        MULTICA_DESKTOP_ACCEPTANCE: "1", MULTICA_DESKTOP_ACCEPTANCE_ROOT: root,
        MULTICA_DESKTOP_ACCEPTANCE_API_URL: scope.base,
        MULTICA_DESKTOP_ACCEPTANCE_WS_URL: scope.base.replace(/^http:/, "ws:") + "/ws",
        MULTICA_DESKTOP_ACCEPTANCE_APP_URL: process.env.PLAYWRIGHT_BASE_URL!,
      } });
    try {
      const observation = await app.evaluate(({ app }) => ({ name: app.getName(), pid: process.pid,
        paths: Object.fromEntries((["home", "appData", "userData", "sessionData", "logs", "crashDumps", "temp", "downloads"] as const).map(key => [key, app.getPath(key)])) }));
      expect(observation.name).toBe("Multica Acceptance");
      for (const [key, location] of Object.entries(observation.paths)) expect(location).toBe(resolve(root, key));
      await testInfo.attach("desktop-process-storage", { body: JSON.stringify(observation), contentType: "application/json" });
      const window = await app.firstWindow();
      await window.waitForLoadState("domcontentloaded");
      const pageErrors: string[] = [];
      window.on("pageerror", error => pageErrors.push(error.message));
      await expect(window.getByRole("textbox", { name: "Email", exact: true })).toBeVisible();
      await window.evaluate(token => {
        localStorage.setItem("multica_token", token);
        localStorage.setItem("multica-locale", "en");
        localStorage.setItem("multica:chat:isOpen", "false");
      }, scope.api.getToken()!);
      const loginRead = window.waitForResponse(r => new URL(r.url()).pathname === "/api/me" && r.request().method() === "GET");
      await window.reload();
      expect((await loginRead).status()).toBe(200);
      const state = await window.evaluate(async () => {
        const api = (window as unknown as { desktopAPI: { runtimeConfig: unknown }; daemonAPI: {
          getStatus(): Promise<unknown>; isCliInstalled(): Promise<boolean>; getPrefs(): Promise<unknown>; start(): Promise<unknown>;
        } });
        return { runtimeConfig: api.desktopAPI.runtimeConfig, daemon: await api.daemonAPI.getStatus(),
          cliInstalled: await api.daemonAPI.isCliInstalled(), prefs: await api.daemonAPI.getPrefs(), start: await api.daemonAPI.start() };
      });
      expect(state).toEqual({ runtimeConfig: { ok: true, config: { schemaVersion: 1, apiUrl: scope.base,
        wsUrl: scope.base.replace(/^http:/, "ws:") + "/ws", appUrl: process.env.PLAYWRIGHT_BASE_URL } }, daemon: { state: "stopped" },
        cliInstalled: false, prefs: { autoStart: false, autoStop: false }, start: { success: false, error: "Disabled in desktop acceptance mode" } });
      const agentsLink = window.locator(`a[data-sidebar="menu-button"][href="${process.env.PLAYWRIGHT_BASE_URL}/${scope.slug}/agents"]`);
      await expect(agentsLink).toHaveCount(1);
      await agentsLink.click();
      await window.locator("[data-page-header]").getByRole("button", { name: "New agent", exact: true }).click();
      await window.getByRole("button", { name: "Configure first, save a draft", exact: true }).click();
      const name = `Desktop Draft ${crypto.randomUUID()}`;
      await window.getByRole("textbox", { name: "Name", exact: true }).fill(name);
      await window.getByRole("textbox", { name: "Description", exact: true }).fill("Desktop isolated configuration");
      await window.getByRole("textbox", { name: "Instructions", exact: true }).fill("Read-only design; no execution approved");
      const tabFrame = window.locator("[data-tab-id]").filter({ has: window.locator("[data-tab-active=true]") });
      await expect(tabFrame).toHaveCount(1);
      const activeTab = await tabFrame.getAttribute("data-tab-id");
      const tabName = await tabFrame.locator("[data-tab-active=true]").getAttribute("aria-label");
      expect(activeTab).toBeTruthy(); expect(tabName).toBeTruthy();
      await window.getByRole("button", { name: "New tab", exact: true }).click();
      await expect(window.locator(`[data-tab-id="${activeTab}"] [data-tab-active=true]`)).toHaveCount(0);
      await window.locator(`[data-tab-id="${activeTab}"]`).getByRole("button", { name: tabName!, exact: true }).click();
      await expect(window.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(name);
      await expect(window.getByRole("textbox", { name: "Description", exact: true })).toHaveValue("Desktop isolated configuration");
      await expect(window.getByRole("textbox", { name: "Instructions", exact: true })).toHaveValue("Read-only design; no execution approved");
      const saved = window.waitForResponse(r => new URL(r.url()).pathname === "/api/agents" && r.request().method() === "POST");
      await window.getByRole("button", { name: "Save draft", exact: true }).click();
      const response = await saved;
      expect(response.status()).toBe(201);
      expect(response.request().postDataJSON()).toEqual({ name, description: "Desktop isolated configuration", instructions: "Read-only design; no execution approved",
        save_as_draft: true, permission_mode: "private" });
      const agent = await response.json() as DraftAgent;
      expect(agent).toMatchObject({ workspace_id: scope.workspaceId, runtime_id: "", runtime_bound: false, status: "offline", owner_id: scope.userId, skills: [] });
      await expect(window.getByText("This agent kept its configuration and history, but needs a runtime before it can run.", { exact: true })).toBeVisible();
      expect(await readAgent(page, scope, agent.id)).toMatchObject({ name, instructions: "Read-only design; no execution approved", runtime_id: "", runtime_bound: false });
      const afterSave = await executionSnapshot(scope);
      expect(afterSave).toEqual({ ...before, agents: 1 });
      await agentsLink.click();
      await window.locator("[data-page-header]").getByRole("button", { name: "New agent", exact: true }).click();
      await window.getByRole("button", { name: "Configure first, save a draft", exact: true }).click();
      await window.getByRole("textbox", { name: "Name", exact: true }).fill("Desktop preserved input");
      let posts = 0;
      await window.route("**/api/agents*", async route => {
        if (new URL(route.request().url()).pathname !== "/api/agents" || route.request().method() !== "POST") return route.continue();
        posts += 1;
        expect(route.request().postDataJSON().runtime_id).toBeUndefined();
        await route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: "runtime_id is required" }) });
      });
      await window.getByRole("button", { name: "Save draft", exact: true }).click();
      const error = window.getByRole("alert").filter({ hasText: /^runtime_id is required$/ });
      await expect(error).toHaveCount(1); await expect(error).toBeVisible();
      await expect(window.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("Desktop preserved input");
      await expect(window.getByRole("button", { name: "Save draft", exact: true })).toBeEnabled();
      expect(posts).toBe(1);
      expect(await executionSnapshot(scope)).toEqual(afterSave);
      expect(pageErrors).toEqual([]);
      await testInfo.attach("desktop-save-refusal", { body: JSON.stringify({ before, afterSave, posts, state, pageErrors }), contentType: "application/json" });
    } catch (error) {
      const windows = app.windows();
      for (const window of windows) {
        await testInfo.attach("desktop-failure-state", { body: JSON.stringify(await window.evaluate(() => ({
          text: document.body.innerText.slice(0, 7000),
          links: Array.from(document.querySelectorAll("a")).map(a => ({ text: a.textContent, href: a.getAttribute("href") })),
          buttons: Array.from(document.querySelectorAll("button")).map(b => ({ text: b.textContent, label: b.getAttribute("aria-label") })),
        }))), contentType: "application/json" });
      }
      throw error;
    } finally {
      await app.close();
    }
  });
});
