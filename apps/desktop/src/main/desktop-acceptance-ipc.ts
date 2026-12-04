import type { DesktopAcceptance } from "./desktop-acceptance";

interface AcceptanceIpc {
  handle(channel: string, listener: (...args: unknown[]) => unknown): unknown;
  on(channel: string, listener: (...args: unknown[]) => unknown): unknown;
}

export const ACCEPTANCE_DISABLED = "Disabled in desktop acceptance mode";

export function initializeDesktopServices(acceptance: DesktopAcceptance | null, ipc: AcceptanceIpc,
  normal: { updater(): void; daemon(): void; directory(): void }): void {
  if (!acceptance) {
    normal.updater();
    normal.daemon();
    normal.directory();
    return;
  }
  const refuse = () => { throw new Error(ACCEPTANCE_DISABLED); };
  const noOperation = () => undefined;
  for (const channel of ["daemon:start", "daemon:stop", "daemon:restart", "daemon:open-log-file"]) {
    ipc.handle(channel, () => ({ success: false, error: ACCEPTANCE_DISABLED }));
  }
  for (const channel of ["daemon:retry-install", "daemon:set-prefs", "updater:download", "updater:install", "updater:set-automatic-updates"]) {
    ipc.handle(channel, refuse);
  }
  for (const channel of ["daemon:sync-token", "daemon:clear-token", "daemon:auto-start"]) ipc.handle(channel, noOperation);
  for (const channel of ["daemon:start-log-stream", "daemon:stop-log-stream"]) ipc.on(channel, noOperation);
  ipc.handle("daemon:set-target-api-url", (_event, url) => {
    if (url !== acceptance.runtimeConfig.apiUrl) refuse();
  });
  ipc.handle("daemon:get-status", () => ({ state: "stopped" }));
  ipc.handle("daemon:probe-runtimes", () => ({ probeResult: "error" }));
  ipc.handle("daemon:get-host-name", () => "");
  ipc.handle("daemon:is-cli-installed", () => false);
  ipc.handle("daemon:get-prefs", () => ({ autoStart: false, autoStop: false }));
  ipc.handle("daemon:reauthenticate", () => ({ ok: false, reason: "transient", message: ACCEPTANCE_DISABLED }));
  ipc.handle("updater:get-preferences", () => ({ automaticUpdates: false }));
  ipc.handle("updater:check", () => ({ ok: false, error: ACCEPTANCE_DISABLED }));
  ipc.handle("local-directory:pick", () => ({ ok: false, reason: "cancelled" }));
  ipc.handle("local-directory:validate", () => ({ ok: false, reason: "error", error: ACCEPTANCE_DISABLED }));
}
