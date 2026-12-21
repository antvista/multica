import { existsSync, lstatSync, mkdirSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { RuntimeConfig } from "../shared/runtime-config";

import type { App, Session } from "electron";

export function configureAcceptanceStorage(policy: DesktopAcceptance, app: Pick<App, "setPath" | "setName">): void {
  const keys = ["home", "appData", "userData", "sessionData", "logs", "crashDumps", "temp", "downloads"] as const;
  if (realpathSync(policy.root) !== policy.root) throw new Error("Acceptance root changed");
  for (const key of keys) {
    const location = join(policy.root, key);
    if (existsSync(location) && (!lstatSync(location).isDirectory() || realpathSync(location) !== location)) {
      throw new Error("Acceptance storage must not traverse links");
    }
  }
  for (const key of keys) {
    const location = join(policy.root, key);
    mkdirSync(location, { recursive: true });
    if (realpathSync(location) !== location) throw new Error("Acceptance storage must not traverse links");
  }
  app.setName("Multica Acceptance");
  for (const key of keys) app.setPath(key, join(policy.root, key));
}

const guardedSessions = new WeakSet<Session>();
export function configureAcceptanceSession(policy: DesktopAcceptance, session: Session, rendererRoot: string): void {
  if (guardedSessions.has(session)) return;
  guardedSessions.add(session);
  session.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !acceptanceRequestAllowed(policy, details.url, rendererRoot) });
  });
  session.on("will-download", event => event.preventDefault());
  session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  session.setPermissionCheckHandler(() => false);
  session.setSpellCheckerLanguages([]);
}

export interface DesktopAcceptance {
  root: string;
  runtimeConfig: RuntimeConfig;
}

export function parseDesktopAcceptance(env: NodeJS.ProcessEnv, workspace: string): DesktopAcceptance | null {
  const flag = env.MULTICA_DESKTOP_ACCEPTANCE;
  if (flag === undefined || flag === "0") return null;
  if (flag !== "1") throw new Error("MULTICA_DESKTOP_ACCEPTANCE must be 0 or 1");
  const root = env.MULTICA_DESKTOP_ACCEPTANCE_ROOT;
  const parent = join(realpathSync(workspace), ".multica", "desktop-acceptance");
  if (!root || !isAbsolute(root) || !/^run-[a-zA-Z0-9-]+$/.test(relative(parent, root)) ||
    !lstatSync(root).isDirectory() || realpathSync(root) !== resolve(root)) {
    throw new Error("Acceptance root must be an existing canonical worktree .multica/desktop-acceptance/run-* directory");
  }
  const api = endpoint(env.MULTICA_DESKTOP_ACCEPTANCE_API_URL, "http:", "/");
  const ws = endpoint(env.MULTICA_DESKTOP_ACCEPTANCE_WS_URL, "ws:", "/ws");
  const web = endpoint(env.MULTICA_DESKTOP_ACCEPTANCE_APP_URL, "http:", "/");
  if (ws.host !== api.host) throw new Error("Acceptance WebSocket must use the explicit API host and port");
  return Object.freeze({ root: resolve(root), runtimeConfig: Object.freeze({
    schemaVersion: 1 as const, apiUrl: api.origin, wsUrl: ws.href, appUrl: web.origin,
  }) });
}

function endpoint(raw: string | undefined, protocol: string, pathname: string): URL {
  if (!raw) throw new Error("All acceptance API/WS/app endpoints must be explicit");
  const url = new URL(raw);
  if (url.protocol !== protocol || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
    !url.port || url.pathname !== pathname || url.username || url.password || url.search || url.hash) {
    throw new Error("Acceptance endpoints must be explicit loopback URLs without credentials or overrides");
  }
  return url;
}

export function acceptanceRequestAllowed(policy: DesktopAcceptance, raw: string, rendererRoot: string): boolean {
  try {
    const url = new URL(raw);
    if (url.username || url.password) return false;
    if (url.protocol === "http:") return [policy.runtimeConfig.apiUrl, policy.runtimeConfig.appUrl].includes(url.origin);
    if (url.protocol === "ws:") return url.origin === new URL(policy.runtimeConfig.wsUrl).origin && url.pathname === "/ws";
    if (url.protocol === "file:") {
      const location = relative(rendererRoot, fileURLToPath(url));
      return location !== ".." && !location.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) && !isAbsolute(location);
    }
    if (url.protocol === "blob:") return acceptanceRequestAllowed(policy, url.pathname, rendererRoot);
    return url.protocol === "data:" || url.href === "about:blank";
  } catch {
    return false;
  }
}
