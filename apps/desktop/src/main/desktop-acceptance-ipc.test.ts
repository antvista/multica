// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { initializeDesktopServices } from "./desktop-acceptance-ipc";
import type { DesktopAcceptance } from "./desktop-acceptance";

const policy: DesktopAcceptance = { root: "/unused", runtimeConfig: { schemaVersion: 1,
  apiUrl: "http://localhost:18300", wsUrl: "ws://localhost:18300/ws", appUrl: "http://localhost:13300" } };
function harness(acceptance: DesktopAcceptance | null) {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const listeners = new Map<string, (...args: unknown[]) => unknown>();
  const normal = { updater: vi.fn(), daemon: vi.fn(), directory: vi.fn() };
  initializeDesktopServices(acceptance, { handle: (channel, callback) => handlers.set(channel, callback),
    on: (channel, callback) => listeners.set(channel, callback) }, normal);
  return { handlers, listeners, normal, invoke: (channel: string, ...args: unknown[]) => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`Missing handler ${channel}`);
    return handler({}, ...args);
  } };
}

describe("acceptance Desktop service IPC", () => {
  it("keeps normal service initialization unchanged when disabled", () => {
    const h = harness(null);
    for (const fn of Object.values(h.normal)) expect(fn).toHaveBeenCalledOnce();
    expect(h.handlers.size).toBe(0);
  });
  it("never initializes real daemon, updater or directory services", () => {
    const h = harness(policy);
    for (const fn of Object.values(h.normal)) expect(fn).not.toHaveBeenCalled();
    expect(h.invoke("daemon:get-status")).toEqual({ state: "stopped" });
    expect(h.invoke("daemon:is-cli-installed")).toBe(false);
    expect(h.invoke("daemon:probe-runtimes")).toEqual({ probeResult: "error" });
    expect(h.invoke("daemon:get-host-name")).toBe("");
    expect(h.invoke("daemon:get-prefs")).toEqual({ autoStart: false, autoStop: false });
    expect(h.invoke("updater:get-preferences")).toEqual({ automaticUpdates: false });
  });
  it.each(["daemon:start", "daemon:stop", "daemon:restart", "daemon:open-log-file"])("refuses %s without claiming success", channel => {
    expect(harness(policy).invoke(channel)).toEqual({ success: false, error: "Disabled in desktop acceptance mode" });
  });
  it.each(["daemon:retry-install", "daemon:set-prefs", "updater:download", "updater:install", "updater:set-automatic-updates"])("explicitly rejects %s", channel => {
    expect(() => harness(policy).invoke(channel, true)).toThrow("Disabled in desktop acceptance mode");
  });
  it("does not persist login credentials or run automatic lifecycle operations", () => {
    const h = harness(policy);
    for (const channel of ["daemon:sync-token", "daemon:clear-token", "daemon:auto-start"]) {
      expect(h.invoke(channel, "unused-token", "unused-user")).toBeUndefined();
    }
    expect(() => h.invoke("daemon:set-target-api-url", "http://localhost:18257")).toThrow();
    expect(h.invoke("daemon:set-target-api-url", policy.runtimeConfig.apiUrl)).toBeUndefined();
    expect(h.invoke("daemon:reauthenticate")).toEqual({ ok: false, reason: "transient", message: "Disabled in desktop acceptance mode" });
    expect(h.listeners.get("daemon:start-log-stream")?.({})).toBeUndefined();
    expect(h.listeners.get("daemon:stop-log-stream")?.({})).toBeUndefined();
  });
  it("refuses native directory selection and automatic update checks", () => {
    const h = harness(policy);
    expect(h.invoke("local-directory:pick")).toEqual({ ok: false, reason: "cancelled" });
    expect(h.invoke("local-directory:validate")).toEqual({ ok: false, reason: "error", error: "Disabled in desktop acceptance mode" });
    expect(h.invoke("updater:check")).toEqual({ ok: false, error: "Disabled in desktop acceptance mode" });
  });
});
