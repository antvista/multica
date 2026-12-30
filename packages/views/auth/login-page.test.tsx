import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement, ReactNode } from "react";
import { I18nProvider } from "@multica/core/i18n/react";
import enCommon from "../locales/en/common.json";
import enAuth from "../locales/en/auth.json";

const mockState = vi.hoisted(() => ({ expired: false }));
const mockGetMe = vi.hoisted(() => vi.fn());
const mockSetToken = vi.hoisted(() => vi.fn());
const mockCliToken = vi.hoisted(() => vi.fn());
const mockStartOIDC = vi.hoisted(() => vi.fn());
vi.mock("@multica/core/auth", () => ({
  useAuthStore: Object.assign((selector: (state: typeof mockState) => unknown) => selector(mockState), { getState: () => mockState }),
}));
vi.mock("@multica/core/api", () => ({ api: { getMe: mockGetMe, setToken: mockSetToken, issueCliToken: mockCliToken, startOIDCLogin: mockStartOIDC } }));
import { LoginPage, validateCliCallback, redirectToCliCallback } from "./login-page";

function Wrapper({ children }: { children: ReactNode }) {
  return <I18nProvider locale="en" resources={{ en: { common: enCommon, auth: enAuth } }}>{children}</I18nProvider>;
}
function view(ui: ReactElement) { return render(ui, { wrapper: Wrapper }); }

beforeEach(() => {
  vi.clearAllMocks();
  mockState.expired = false;
  mockGetMe.mockRejectedValue(new Error("unauthorized"));
  localStorage.clear();
  sessionStorage.clear();
  Object.defineProperty(window, "location", { writable: true, value: { href: "http://localhost:3000" } });
});

describe("LoginPage", () => {
  it("removes email and code controls and reports missing providers", () => {
    view(<LoginPage onSuccess={vi.fn()} />);
    expect(screen.getByText("Sign in to Multica")).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /send|resend|continue/i })).not.toBeInTheDocument();
    expect(screen.getByText(/no sign-in provider is configured/i)).toBeInTheDocument();
  });
  it("preserves configured SSO and its authorization context", async () => {
    const state = "oidc.test-state";
    mockStartOIDC.mockResolvedValue({ authorization_url: "https://idp.test/authorize", state });
    view(<LoginPage onSuccess={vi.fn()} sso={{ context: "platform:mobile,mobile_state:test" }} />);
    await userEvent.click(screen.getByRole("button", { name: "Continue with SSO" }));
    expect(sessionStorage.getItem(`multica_oidc_${state}`)).toBe("platform:mobile,mobile_state:test");
    expect(window.location.href).toBe("https://idp.test/authorize");
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });
  it("shows SSO errors and allows retry", async () => {
    mockStartOIDC.mockRejectedValue(new Error("SSO provider discovery failed"));
    view(<LoginPage onSuccess={vi.fn()} sso={{}} />);
    const button = screen.getByRole("button", { name: "Continue with SSO" });
    await userEvent.click(button);
    expect(await screen.findByRole("alert")).toHaveTextContent("SSO provider discovery failed");
    expect(button).toBeEnabled();
  });
  it("uses the desktop external SSO callback when supplied", async () => {
    const callback = vi.fn();
    view(<LoginPage onSuccess={vi.fn()} onSSOLogin={callback} />);
    await userEvent.click(screen.getByRole("button", { name: "Continue with SSO" }));
    expect(callback).toHaveBeenCalledOnce();
    expect(mockStartOIDC).not.toHaveBeenCalled();
  });
  it("keeps Google authorization parameters", async () => {
    view(<LoginPage onSuccess={vi.fn()} google={{ clientId: "client", redirectUri: "https://multica.test/auth/callback", state: "platform:desktop" }} />);
    await userEvent.click(screen.getByRole("button", { name: "Continue with Google" }));
    const url = new URL(window.location.href);
    expect(url.origin).toBe("https://accounts.google.com");
    expect(url.searchParams.get("client_id")).toBe("client");
    expect(url.searchParams.get("state")).toBe("platform:desktop");
  });
  it("keeps the custom Google handler", async () => {
    const callback = vi.fn();
    view(<LoginPage onSuccess={vi.fn()} onGoogleLogin={callback} />);
    await userEvent.click(screen.getByRole("button", { name: "Continue with Google" }));
    expect(callback).toHaveBeenCalledOnce();
  });
  it("keeps session expiry feedback", () => {
    mockState.expired = true;
    view(<LoginPage onSuccess={vi.fn()} sso={{}} />);
    expect(screen.getByText(/your session expired/i)).toBeInTheDocument();
  });
  it("authorizes CLI from an existing cookie session", async () => {
    mockGetMe.mockResolvedValue({ id: "user", email: "user@test.invalid", name: "User" });
    mockCliToken.mockResolvedValue({ token: "fresh-token" });
    const callback = vi.fn();
    view(<LoginPage onSuccess={vi.fn()} onTokenObtained={callback} cliCallback={{ url: "http://localhost:9000/callback", state: "state" }} />);
    await screen.findByRole("button", { name: "Authorize" });
    await userEvent.click(screen.getByRole("button", { name: "Authorize" }));
    await waitFor(() => expect(window.location.href).toBe("http://localhost:9000/callback?token=fresh-token&state=state"));
    expect(callback).toHaveBeenCalledOnce();
  });
  it("preserves a stored token even when the cookie probe clears storage", async () => {
    localStorage.setItem("multica_token", "stored-token");
    mockGetMe.mockImplementationOnce(() => { localStorage.removeItem("multica_token"); return Promise.reject(new Error("no cookie")); }).mockResolvedValue({ id: "user", email: "user@test.invalid" });
    view(<LoginPage onSuccess={vi.fn()} cliCallback={{ url: "http://localhost:9000/callback", state: "state" }} />);
    await screen.findByRole("button", { name: "Authorize" });
    await userEvent.click(screen.getByRole("button", { name: "Authorize" }));
    expect(window.location.href).toContain("token=stored-token");
    expect(mockCliToken).not.toHaveBeenCalled();
  });
  it("different account returns to provider login, never email", async () => {
    mockGetMe.mockResolvedValue({ id: "user", email: "user@test.invalid" });
    view(<LoginPage onSuccess={vi.fn()} sso={{}} cliCallback={{ url: "http://localhost:9000/callback", state: "state" }} />);
    await screen.findByRole("button", { name: "Authorize" });
    await userEvent.click(screen.getByRole("button", { name: "Use a different account" }));
    expect(screen.getByRole("button", { name: "Continue with SSO" })).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });
  it("reports failed CLI authorization without returning to email", async () => {
    mockGetMe.mockResolvedValue({ id: "user", email: "user@test.invalid" });
    mockCliToken.mockRejectedValue(new Error("failed"));
    view(<LoginPage onSuccess={vi.fn()} sso={{}} cliCallback={{ url: "http://localhost:9000/callback", state: "state" }} />);
    await userEvent.click(await screen.findByRole("button", { name: "Authorize" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/failed to authorize cli/i);
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });
  it("keeps logo and extra slots", () => {
    view(<LoginPage onSuccess={vi.fn()} logo={<span>Logo</span>} extra={<span>Download</span>} />);
    expect(screen.getByText("Logo")).toBeInTheDocument();
    expect(screen.getByText("Download")).toBeInTheDocument();
  });
});

describe("CLI callback", () => {
  it.each(["http://localhost:9000/callback", "http://127.0.0.1:9000/callback", "http://10.0.0.2:9000/callback", "http://172.16.0.2:9000/callback", "http://192.168.1.2:9000/callback"])("allows existing local targets: %s", (value) => expect(validateCliCallback(value)).toBe(true));
  it.each(["https://localhost/callback", "http://example.com/callback", "http://172.15.0.1/callback", "http://172.32.0.1/callback", "javascript:alert(1)"])("rejects external targets: %s", (value) => expect(validateCliCallback(value)).toBe(false));
  it("encodes token and state and preserves existing query", () => {
    redirectToCliCallback("http://localhost:9000/callback?existing=1", "token+value", "state&value");
    expect(window.location.href).toBe("http://localhost:9000/callback?existing=1&token=token%2Bvalue&state=state%26value");
  });
});
