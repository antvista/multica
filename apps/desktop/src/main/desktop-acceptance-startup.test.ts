// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

const mocks = vi.hoisted(() => {
  const paths = new Map<string, string>();
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const events = new Map<string, (...args: unknown[]) => unknown>();
  const session = { webRequest: { onBeforeRequest: vi.fn(), onBeforeSendHeaders: vi.fn() }, on: vi.fn(),
    setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn(), setSpellCheckerLanguages: vi.fn() };
  const window = { id: 1, on: vi.fn(), loadURL: vi.fn(), loadFile: vi.fn(), isDestroyed: () => false,
    webContents: { session, on: vi.fn(), setWindowOpenHandler: vi.fn(), send: vi.fn() } };
  const app = { commandLine: { appendSwitch: vi.fn() }, dock: { setBadge: vi.fn(), setIcon: vi.fn() },
    setName: vi.fn(), setPath: vi.fn((key: string, path: string) => paths.set(key, path)),
    getPath: vi.fn((key: string) => paths.get(key) ?? `/unused/${key}`),
    setAsDefaultProtocolClient: vi.fn(), requestSingleInstanceLock: () => true, quit: vi.fn(),
    on: vi.fn((key: string, fn: (...args: unknown[]) => unknown) => events.set(key, fn)),
    whenReady: () => Promise.resolve(), getPreferredSystemLanguages: () => ["en"],
    getVersion: () => "1.0.0", isPackaged: false };
  return { app, paths, handlers, events, session, window, fixPath: vi.fn(), updater: vi.fn(), daemon: vi.fn(),
    directory: vi.fn(), loadRuntime: vi.fn(), external: vi.fn(), download: vi.fn(), contextMenu: vi.fn(),
    devLog: vi.fn(), windowState: vi.fn() };
});
vi.mock("electron", () => ({ app: mocks.app, ipcMain: { handle: (k: string, f: (...args: unknown[]) => unknown) => mocks.handlers.set(k, f), on: (k: string, f: (...args: unknown[]) => unknown) => mocks.events.set(k, f) },
  BrowserWindow: Object.assign(vi.fn(function () { return mocks.window; }), { fromWebContents: () => mocks.window, getAllWindows: () => [mocks.window] }),
  dialog: {}, nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  Notification: { isSupported: () => false }, screen: { getAllDisplays: () => [], getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1280, height: 900 } }) } }));
vi.mock("@electron-toolkit/utils", () => ({ is: { dev: true }, electronApp: { setAppUserModelId: vi.fn() }, optimizer: { watchWindowShortcuts: vi.fn() } }));
vi.mock("fix-path", () => ({ default: mocks.fixPath }));
vi.mock("./updater", () => ({ setupAutoUpdater: mocks.updater, createElectronBusyInstallPrompt: vi.fn() }));
vi.mock("./daemon-manager", () => ({ setupDaemonManager: mocks.daemon, prepareDaemonForUpdateInstall: vi.fn(), resumeDaemonAfterAbortedUpdateInstall: vi.fn() }));
vi.mock("./local-directory", () => ({ setupLocalDirectory: mocks.directory }));
vi.mock("./external-url", () => ({ openExternalSafely: mocks.external, downloadURLSafely: mocks.download }));
vi.mock("./context-menu", () => ({ installContextMenu: mocks.contextMenu }));
vi.mock("./runtime-config-loader", () => ({ loadRuntimeConfig: mocks.loadRuntime }));
vi.mock("./renderer-recovery", () => ({ createElectronReloadPrompt: vi.fn(), installRendererRecoveryHandlers: vi.fn() }));
vi.mock("./dev-log", () => ({ createBestEffortDevLog: mocks.devLog }));
vi.mock("./window-state", () => ({ loadWindowState: mocks.windowState, resolveWindowOptions: () => ({ width: 1280, height: 900 }),
  saveWindowStateToFile: vi.fn(), snapshotWindowState: vi.fn(), windowStateFilePath: (root: string) => join(root, "window-state.json") }));
vi.mock("./navigation-gestures", () => ({ installNavigationGestures: vi.fn() }));
vi.mock("./navigation-guard", () => ({ installNavigationGuard: vi.fn() }));

const workspace = resolve(import.meta.dirname, "../../../..");
let root: string;
beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  mocks.paths.clear(); mocks.handlers.clear(); mocks.events.clear();
  mocks.loadRuntime.mockResolvedValue({ ok: true, config: { schemaVersion: 1, apiUrl: "http://localhost:8080", wsUrl: "ws://localhost:8080/ws", appUrl: "http://localhost:3000" } });
  mkdirSync(join(workspace, ".multica/desktop-acceptance"), { recursive: true });
  root = mkdtempSync(join(workspace, ".multica/desktop-acceptance/run-startup-"));
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); });
function enable() {
  vi.stubEnv("MULTICA_DESKTOP_ACCEPTANCE", "1");
  vi.stubEnv("MULTICA_DESKTOP_ACCEPTANCE_ROOT", root);
  vi.stubEnv("MULTICA_DESKTOP_ACCEPTANCE_API_URL", "http://localhost:18300");
  vi.stubEnv("MULTICA_DESKTOP_ACCEPTANCE_WS_URL", "ws://localhost:18300/ws");
  vi.stubEnv("MULTICA_DESKTOP_ACCEPTANCE_APP_URL", "http://localhost:13300");
}

describe("main startup acceptance wiring", () => {
  it("isolates storage and avoids real services, user config, shell recovery and protocol registration", async () => {
    enable();
    await import("./index");
    await vi.waitFor(() => expect(mocks.window.loadFile).toHaveBeenCalledOnce());
    expect(mocks.app.setName).toHaveBeenCalledWith("Multica Acceptance");
    expect(mocks.paths.get("userData")).toBe(join(root, "userData"));
    expect(mocks.paths.get("home")).toBe(join(root, "home"));
    expect(mocks.windowState).toHaveBeenCalledWith(join(root, "userData/window-state.json"));
    for (const fn of [mocks.loadRuntime, mocks.fixPath, mocks.app.setAsDefaultProtocolClient, mocks.updater, mocks.daemon, mocks.directory, mocks.contextMenu, mocks.devLog]) expect(fn).not.toHaveBeenCalled();
    expect(mocks.session.webRequest.onBeforeRequest).toHaveBeenCalledOnce();
    expect(mocks.handlers.get("daemon:get-status")?.({})).toEqual({ state: "stopped" });
    const runtimeEvent = { returnValue: undefined };
    mocks.events.get("runtime-config:get")!(runtimeEvent);
    expect(runtimeEvent.returnValue).toEqual({ ok: true, config: { schemaVersion: 1,
      apiUrl: "http://localhost:18300", wsUrl: "ws://localhost:18300/ws", appUrl: "http://localhost:13300" } });
    mocks.events.get("notification:show")!({ sender: mocks.window.webContents }, {});
    mocks.events.get("badge:set")!({}, 10);
    expect(mocks.app.dock.setBadge).not.toHaveBeenCalled();
    expect(() => mocks.handlers.get("shell:openExternal")?.({}, "https://example.com")).toThrow("Disabled in desktop acceptance mode");
    expect(() => mocks.handlers.get("file:download-url")?.({}, "https://example.com")).toThrow("Disabled in desktop acceptance mode");
    expect(mocks.external).not.toHaveBeenCalled(); expect(mocks.download).not.toHaveBeenCalled();
  });
  it("denies external opens from dedicated issue windows as well as the main window", async () => {
    enable(); await import("./index");
    await vi.waitFor(() => expect(mocks.window.loadFile).toHaveBeenCalledOnce());
    const openIssue = mocks.handlers.get("window:open-issue")!;
    expect(openIssue({ sender: mocks.window.webContents }, { path: "/acme/issues/issue-1", title: "Test" })).toEqual({ ok: true });
    for (const [handler] of mocks.window.webContents.setWindowOpenHandler.mock.calls) {
      expect(handler({ url: "https://external.example.com/" })).toEqual({ action: "deny" });
    }
    expect(mocks.external).not.toHaveBeenCalled();
  });
  it("retains normal startup defaults when the acceptance flag is disabled", async () => {
    vi.stubEnv("MULTICA_DESKTOP_ACCEPTANCE", "0");
    await import("./index");
    await vi.waitFor(() => expect(mocks.daemon).toHaveBeenCalledOnce());
    expect(mocks.loadRuntime).toHaveBeenCalledOnce();
    expect(mocks.updater).toHaveBeenCalledOnce(); expect(mocks.directory).toHaveBeenCalledOnce();
    expect(mocks.app.setAsDefaultProtocolClient).toHaveBeenCalledOnce();
    expect(mocks.app.setName).toHaveBeenCalledWith("Multica Canary");
    expect(mocks.session.webRequest.onBeforeRequest).not.toHaveBeenCalled();
  });
  it("rejects invalid acceptance configuration before invoking any startup effect", async () => {
    enable(); vi.stubEnv("MULTICA_DESKTOP_ACCEPTANCE_API_URL", "https://api.multica.ai");
    await expect(import("./index")).rejects.toThrow();
    for (const fn of [mocks.fixPath, mocks.app.setAsDefaultProtocolClient, mocks.app.setPath, mocks.daemon, mocks.updater]) expect(fn).not.toHaveBeenCalled();
  });
});
