// @vitest-environment node
import { describe, expect, it } from "vitest";
import { sanitizeNextUrl, validateMobileAuthState, mobileAuthCallbackUrl, mobileAuthCallbackToken } from "./utils";

describe("mobile SSO handoff", () => {
  const state = "a".repeat(64);
  it("round-trips a token only for the same mobile session", () => {
    const url = mobileAuthCallbackUrl("test-token", state);
    expect(mobileAuthCallbackToken(url, state)).toBe("test-token");
  });
  it.each(["", "short", "x".repeat(64), "a".repeat(65)])("rejects invalid session state: %s", (value) => {
    expect(validateMobileAuthState(value)).toBe(false);
    expect(() => mobileAuthCallbackUrl("token", value)).toThrow();
  });
  it("rejects mismatched state, duplicate parameters and external callbacks", () => {
    const url = mobileAuthCallbackUrl("token", state);
    expect(() => mobileAuthCallbackToken(url, "b".repeat(64))).toThrow();
    expect(() => mobileAuthCallbackToken(url + "&token=other", state)).toThrow();
    expect(() => mobileAuthCallbackToken(url + "&state=" + state, state)).toThrow();
    expect(() => mobileAuthCallbackToken(url.replace("multica:", "https:"), state)).toThrow();
    expect(() => mobileAuthCallbackToken(url + "#fragment", state)).toThrow();
    expect(() => mobileAuthCallbackToken(mobileAuthCallbackUrl("token", state).replace("token=token", "token="), state)).toThrow();
  });
});

describe("sanitizeNextUrl", () => {
  it("accepts single-slash relative paths", () => {
    expect(sanitizeNextUrl("/issues")).toBe("/issues");
    expect(sanitizeNextUrl("/invite/123")).toBe("/invite/123");
    expect(sanitizeNextUrl("/issues?tab=assigned#top")).toBe(
      "/issues?tab=assigned#top",
    );
  });

  it("returns null for null or empty input", () => {
    expect(sanitizeNextUrl(null)).toBeNull();
    expect(sanitizeNextUrl("")).toBeNull();
  });

  it("rejects absolute URLs", () => {
    expect(sanitizeNextUrl("https://evil.example")).toBeNull();
    expect(sanitizeNextUrl("http://evil.example/path")).toBeNull();
  });

  it("rejects javascript: and other non-http schemes", () => {
    // Caught by the leading-slash rule, but named here so future edits
    // to the regex don't silently drop protection against this vector.
    expect(sanitizeNextUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeNextUrl("data:text/html,<script>")).toBeNull();
  });

  it("rejects protocol-relative URLs", () => {
    expect(sanitizeNextUrl("//evil.example")).toBeNull();
    expect(sanitizeNextUrl("//evil.example/path")).toBeNull();
  });

  it("rejects paths containing backslashes", () => {
    expect(sanitizeNextUrl("/\\evil.example")).toBeNull();
    expect(sanitizeNextUrl("\\\\evil.example")).toBeNull();
  });

  it("rejects paths containing control characters", () => {
    expect(sanitizeNextUrl("/safe\u0000bad")).toBeNull();
    expect(sanitizeNextUrl("/safe\tbad")).toBeNull();
    expect(sanitizeNextUrl("/safe\r\nbad")).toBeNull();
  });
});
