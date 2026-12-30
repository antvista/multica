"use client";

import { useState, useEffect, useRef, type ReactNode } from "react";
import { Card, CardHeader, CardTitle, CardContent, CardFooter, CardDescription } from "@multica/ui/components/ui/card";
import { Alert, AlertDescription } from "@multica/ui/components/ui/alert";
import { Button } from "@multica/ui/components/ui/button";
import { useAuthStore } from "@multica/core/auth";
import { api } from "@multica/core/api";
import type { User } from "@multica/core/types";
import { useT } from "../i18n";

interface GoogleAuthConfig {
  clientId: string;
  redirectUri: string;
  state?: string;
}
interface CliCallbackConfig {
  url: string;
  state: string;
}
interface LoginPageProps {
  logo?: ReactNode;
  onSuccess: () => void;
  google?: GoogleAuthConfig;
  cliCallback?: CliCallbackConfig;
  onTokenObtained?: () => void;
  onGoogleLogin?: () => void;
  sso?: { context?: string };
  onSSOLogin?: () => void;
  extra?: ReactNode;
}

export function redirectToCliCallback(url: string, token: string, state: string) {
  const separator = url.includes("?") ? "&" : "?";
  window.location.href = `${url}${separator}token=${encodeURIComponent(token)}&state=${encodeURIComponent(state)}`;
}

export function validateCliCallback(cliCallback: string): boolean {
  try {
    const cbUrl = new URL(cliCallback);
    if (cbUrl.protocol !== "http:") return false;
    const h = cbUrl.hostname;
    if (h === "localhost" || h === "127.0.0.1") return true;
    if (/^10\./.test(h)) return true;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
    if (/^192\.168\./.test(h)) return true;
    return false;
  } catch {
    return false;
  }
}

export function LoginPage({ logo, google, cliCallback, onTokenObtained, onGoogleLogin, sso, onSSOLogin, extra }: LoginPageProps) {
  const { t } = useT("auth");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [existingUser, setExistingUser] = useState<User | null>(null);
  const authSourceRef = useRef<"cookie" | "localStorage">("cookie");
  const sessionExpired = useAuthStore((state) => state.expired);
  const hasProvider = !!(google || onGoogleLogin || sso || onSSOLogin);

  useEffect(() => {
    if (!cliCallback) return;
    const storedToken = localStorage.getItem("multica_token");
    api.setToken(null);
    api.getMe().then((user) => {
      authSourceRef.current = "cookie";
      setExistingUser(user);
    }).catch(() => {
      if (!storedToken) return;
      localStorage.setItem("multica_token", storedToken);
      api.setToken(storedToken);
      api.getMe().then((user) => {
        authSourceRef.current = "localStorage";
        setExistingUser(user);
      }).catch(() => {
        api.setToken(null);
        localStorage.removeItem("multica_token");
      });
    });
  }, [cliCallback]);

  const handleCliAuthorize = async () => {
    if (!cliCallback) return;
    setLoading(true);
    setError("");
    try {
      const token = authSourceRef.current === "localStorage"
        ? localStorage.getItem("multica_token")
        : (await api.issueCliToken()).token;
      if (!token) throw new Error("token missing");
      onTokenObtained?.();
      redirectToCliCallback(cliCallback.url, token, cliCallback.state);
    } catch {
      setError(t(($) => $.errors.cli_auth_failed));
      setExistingUser(null);
      setLoading(false);
    }
  };

  const handleGoogleLogin = () => {
    if (onGoogleLogin) { onGoogleLogin(); return; }
    if (!google) return;
    const params = new URLSearchParams({
      client_id: google.clientId, redirect_uri: google.redirectUri,
      response_type: "code", scope: "openid email profile",
      access_type: "offline", prompt: "select_account",
    });
    if (google.state) params.set("state", google.state);
    window.location.href = `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
  };

  const handleSSOLogin = async () => {
    if (onSSOLogin) { onSSOLogin(); return; }
    if (!sso) return;
    setLoading(true);
    setError("");
    try {
      const { authorization_url: authorizationUrl, state } = await api.startOIDCLogin();
      sessionStorage.setItem(`multica_oidc_${state}`, sso.context ?? "");
      window.location.href = authorizationUrl;
    } catch (err) {
      setError(err instanceof Error ? err.message : t(($) => $.web.callback.login_failed));
      setLoading(false);
    }
  };

  if (existingUser && cliCallback) {
    return (
      <div className="flex min-h-svh items-center justify-center">
        <Card className="w-full max-w-sm">
          <CardHeader className="text-center">
            {logo && <div className="mx-auto mb-4">{logo}</div>}
            <CardTitle className="text-display-sm">{t(($) => $.cli.title)}</CardTitle>
            <CardDescription>{t(($) => $.cli.description, { email: existingUser.email })}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <Button onClick={handleCliAuthorize} disabled={loading} className="w-full" size="lg" aria-busy={loading}>
              {loading ? t(($) => $.cli.authorizing) : t(($) => $.cli.authorize)}
            </Button>
            <Button variant="ghost" className="w-full" onClick={() => setExistingUser(null)}>
              {t(($) => $.cli.different_account)}
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="flex min-h-svh items-center justify-center">
      <Card className="w-full max-w-sm">
        <CardHeader className="text-center">
          {logo && <div className="mx-auto mb-4">{logo}</div>}
          <CardTitle className="text-display-sm">{t(($) => $.signin.title)}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {sessionExpired && <Alert><AlertDescription>{t(($) => $.errors.session_expired)}</AlertDescription></Alert>}
          {!hasProvider && <Alert><AlertDescription>{t(($) => $.signin.unavailable)}</AlertDescription></Alert>}
          {error && <p role="alert" className="text-body text-destructive">{error}</p>}
        </CardContent>
        <CardFooter className="flex flex-col gap-3">
          {(sso || onSSOLogin) && <Button type="button" className="w-full" size="lg" onClick={handleSSOLogin} disabled={loading} aria-busy={loading}>{t(($) => $.signin.sso)}</Button>}
          {(google || onGoogleLogin) && <Button type="button" variant="outline" className="w-full" size="lg" onClick={handleGoogleLogin} disabled={loading}>{t(($) => $.signin.google)}</Button>}
          {extra && <div className="w-full pt-1 text-center">{extra}</div>}
        </CardFooter>
      </Card>
    </div>
  );
}
