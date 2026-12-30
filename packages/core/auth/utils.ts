/**
 * Validate a post-login redirect URL and return it only if safe to follow.
 *
 * Only single-slash relative paths (e.g. `/invite/abc`) are accepted. Returns
 * `null` for unsafe or empty input — call sites decide the fallback so this
 * helper never overloads a specific path with "user did not pass next".
 *
 * Rejects:
 *   - `null` / empty string
 *   - absolute URLs (`https://evil.com`, `javascript:alert(1)`, …)
 *   - protocol-relative URLs (`//evil.com`)
 *   - paths containing backslashes (Windows-style or `/\\host`)
 *   - paths containing ASCII control characters (`\x00`–`\x1f`)
 */
export function sanitizeNextUrl(raw: string | null): string | null {
  if (!raw) return null;
  if (!raw.startsWith("/") || raw.startsWith("//")) return null;
  // eslint-disable-next-line no-control-regex -- intentional: rejecting control chars is the whole point
  if (/[\x00-\x1f\\]/.test(raw)) return null;
  return raw;
}

export const MOBILE_AUTH_CALLBACK_URL = "multica://login";

export function validateMobileAuthState(value: string | null): value is string {
  return value !== null && /^[a-f0-9]{64}$/.test(value);
}

export function mobileAuthCallbackUrl(token: string, state: string): string {
  if (!token || !validateMobileAuthState(state)) {
    throw new Error("Invalid mobile login handoff");
  }
  const url = new URL(MOBILE_AUTH_CALLBACK_URL);
  url.searchParams.set("token", token);
  url.searchParams.set("state", state);
  return url.toString();
}

export function mobileAuthCallbackToken(raw: string, expectedState: string): string {
  const url = new URL(raw);
  const callback = new URL(MOBILE_AUTH_CALLBACK_URL);
  if (url.protocol !== callback.protocol || url.host !== callback.host ||
      url.pathname !== callback.pathname || url.hash || url.username || url.password ||
      !validateMobileAuthState(expectedState) ||
      url.searchParams.getAll("state").length !== 1 ||
      url.searchParams.get("state") !== expectedState ||
      url.searchParams.getAll("token").length !== 1) {
    throw new Error("Invalid mobile login handoff");
  }
  const token = url.searchParams.get("token");
  if (!token) throw new Error("Mobile login token missing");
  return token;
}
