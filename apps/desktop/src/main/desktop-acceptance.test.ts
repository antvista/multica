// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { resolve, join } from "node:path";
import { parseDesktopAcceptance, acceptanceRequestAllowed, configureAcceptanceStorage, configureAcceptanceSession } from "./desktop-acceptance";
import type { Session } from "electron";

const workspace = resolve(import.meta.dirname, "../../../..");
const parent = join(workspace, ".multica", "desktop-acceptance");
const roots: string[] = [];
function fixture() {
  mkdirSync(parent, { recursive: true });
  const root = mkdtempSync(join(parent, "run-"));
  roots.push(root);
  return { MULTICA_DESKTOP_ACCEPTANCE: "1", MULTICA_DESKTOP_ACCEPTANCE_ROOT: root,
    MULTICA_DESKTOP_ACCEPTANCE_API_URL: "http://localhost:18300",
    MULTICA_DESKTOP_ACCEPTANCE_WS_URL: "ws://localhost:18300/ws",
    MULTICA_DESKTOP_ACCEPTANCE_APP_URL: "http://localhost:13300" };
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe("desktop acceptance policy", () => {
  it("sets every app-owned storage path inside the isolated root", () => {
    const policy = parseDesktopAcceptance(fixture(), workspace)!;
    const app = { setName: vi.fn(), setPath: vi.fn() };
    configureAcceptanceStorage(policy, app);
    expect(app.setName).toHaveBeenCalledWith("Multica Acceptance");
    expect(app.setPath.mock.calls.map(([name]) => name)).toEqual([
      "home", "appData", "userData", "sessionData", "logs", "crashDumps", "temp", "downloads",
    ]);
    for (const [, path] of app.setPath.mock.calls) expect(path).toMatch(new RegExp(`^${policy.root}/`));
  });
  it("rejects an existing linked storage child before setting any app paths", () => {
    const policy = parseDesktopAcceptance(fixture(), workspace)!;
    const target = fixture().MULTICA_DESKTOP_ACCEPTANCE_ROOT;
    symlinkSync(target, join(policy.root, "downloads"));
    const app = { setName: vi.fn(), setPath: vi.fn() };
    expect(() => configureAcceptanceStorage(policy, app)).toThrow();
    expect(app.setPath).not.toHaveBeenCalled();
    expect(app.setName).not.toHaveBeenCalled();
  });
  it("installs session blocking before requests and denies all downloads and permissions", () => {
    const policy = parseDesktopAcceptance(fixture(), workspace)!;
    const session = { webRequest: { onBeforeRequest: vi.fn() }, on: vi.fn(),
      setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn(),
      setSpellCheckerLanguages: vi.fn(), setPreloads: vi.fn(),
    };
    const rendererRoot = join(workspace, "apps/desktop/out/renderer");
    configureAcceptanceSession(policy, session as unknown as Session, rendererRoot);
    const request = session.webRequest.onBeforeRequest.mock.calls[0][0];
    const callback = vi.fn();
    request({ url: "https://external.example.com/analytics" }, callback);
    expect(callback).toHaveBeenCalledWith({ cancel: true });
    request({ url: `${policy.runtimeConfig.apiUrl}/api/me` }, callback);
    expect(callback).toHaveBeenLastCalledWith({ cancel: false });
    const denyDownload = session.on.mock.calls.find(([event]) => event === "will-download")![1];
    const event = { preventDefault: vi.fn() };
    denyDownload(event);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    const permission = session.setPermissionRequestHandler.mock.calls[0][0];
    permission({}, "notifications", callback);
    expect(callback).toHaveBeenLastCalledWith(false);
    expect(session.setPermissionCheckHandler.mock.calls[0][0]()).toBe(false);
    expect(session.setSpellCheckerLanguages).toHaveBeenCalledWith([]);
    configureAcceptanceSession(policy, session as unknown as Session, rendererRoot);
    expect(session.webRequest.onBeforeRequest).toHaveBeenCalledTimes(1);
  });
  it("is disabled without opt-in and does not inspect files or endpoints", () => {
    expect(parseDesktopAcceptance({}, workspace)).toBeNull();
    expect(parseDesktopAcceptance({ MULTICA_DESKTOP_ACCEPTANCE: "0", MULTICA_DESKTOP_ACCEPTANCE_ROOT: "/bad" }, workspace)).toBeNull();
  });
  it.each(["true", "yes", "", "2"])("rejects ambiguous flag %j", flag => {
    expect(() => parseDesktopAcceptance({ MULTICA_DESKTOP_ACCEPTANCE: flag }, workspace)).toThrow();
  });
  it("requires an existing canonical run directory and all explicit local endpoints", () => {
    const env = fixture();
    const policy = parseDesktopAcceptance(env, workspace)!;
    expect(policy.root).toBe(env.MULTICA_DESKTOP_ACCEPTANCE_ROOT);
    expect(policy.runtimeConfig).toEqual({ schemaVersion: 1, apiUrl: env.MULTICA_DESKTOP_ACCEPTANCE_API_URL,
      wsUrl: env.MULTICA_DESKTOP_ACCEPTANCE_WS_URL, appUrl: env.MULTICA_DESKTOP_ACCEPTANCE_APP_URL });
    for (const key of Object.keys(env).filter(key => key !== "MULTICA_DESKTOP_ACCEPTANCE")) {
      expect(() => parseDesktopAcceptance({ ...env, [key]: undefined }, workspace)).toThrow();
    }
    for (const root of [workspace, parent, ".multica/desktop-acceptance/run-1", join(parent, "missing")]) {
      expect(() => parseDesktopAcceptance({ ...env, MULTICA_DESKTOP_ACCEPTANCE_ROOT: root }, workspace)).toThrow();
    }
  });
  it("rejects symlink run directories", () => {
    const env = fixture();
    const link = join(parent, "run-link");
    symlinkSync(env.MULTICA_DESKTOP_ACCEPTANCE_ROOT, link);
    roots.push(link);
    expect(() => parseDesktopAcceptance({ ...env, MULTICA_DESKTOP_ACCEPTANCE_ROOT: link }, workspace)).toThrow();
  });
  it.each([
    ["API", "https://api.multica.ai"], ["API", "http://localhost:18300/api"],
    ["API", "http://user:secret@localhost:18300"], ["API", "http://localhost:18300?host=x"],
    ["WS", "ws://localhost:18301/ws"], ["WS", "wss://localhost:18300/ws"],
    ["APP", "http://localhost.evil:13300"], ["APP", "http://localhost"],
  ])("rejects unsafe or contradictory %s endpoint %s", (kind, url) => {
    const env = fixture();
    expect(() => parseDesktopAcceptance({ ...env, [`MULTICA_DESKTOP_ACCEPTANCE_${kind}_URL`]: url }, workspace)).toThrow();
  });
  it("restricts session requests to the explicit endpoints and bundled renderer", () => {
    const policy = parseDesktopAcceptance(fixture(), workspace)!;
    const rendererRoot = join(workspace, "apps/desktop/out/renderer");
    expect(acceptanceRequestAllowed(policy, "http://localhost:18300/api/me", rendererRoot)).toBe(true);
    expect(acceptanceRequestAllowed(policy, "ws://localhost:18300/ws", rendererRoot)).toBe(true);
    expect(acceptanceRequestAllowed(policy, "http://localhost:13300/login", rendererRoot)).toBe(true);
    expect(acceptanceRequestAllowed(policy, `file://${rendererRoot}/index.html`, rendererRoot)).toBe(true);
    expect(acceptanceRequestAllowed(policy, "file:///etc/passwd", rendererRoot)).toBe(false);
    expect(acceptanceRequestAllowed(policy, "https://telemetry.example.com/event", rendererRoot)).toBe(false);
    expect(acceptanceRequestAllowed(policy, "http://localhost:18257/health", rendererRoot)).toBe(false);
    expect(acceptanceRequestAllowed(policy, "ws://localhost:18300/other", rendererRoot)).toBe(false);
    expect(acceptanceRequestAllowed(policy, "blob:http://localhost:18257/id", rendererRoot)).toBe(false);
  });
});
