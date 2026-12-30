import { useState } from "react";
import { View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { router } from "expo-router";
import * as Crypto from "expo-crypto";
import * as WebBrowser from "expo-web-browser";
import { MOBILE_AUTH_CALLBACK_URL, mobileAuthCallbackToken } from "@multica/core/auth/utils";
import { Text } from "@/components/ui/text";
import { Button } from "@/components/ui/button";
import { MulticaLogo } from "@/components/brand/multica-logo";
import { useAuthStore } from "@/data/auth-store";
import { useT } from "@/lib/i18n";

WebBrowser.maybeCompleteAuthSession();

export default function Login() {
  const { t } = useT("auth");
  const loginWithToken = useAuthStore((state) => state.loginWithToken);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onSubmit = async () => {
    setSubmitting(true);
    setError(null);
    try {
      const origin = process.env.EXPO_PUBLIC_WEB_URL;
      if (!origin) throw new Error("Web sign-in URL is not configured");
      const loginUrl = new URL("/login", origin);
      const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(loginUrl.hostname);
      if ((loginUrl.protocol !== "https:" && !(loginUrl.protocol === "http:" && loopback)) || loginUrl.username || loginUrl.password) {
        throw new Error("Web sign-in URL must use HTTPS");
      }
      const state = Array.from(await Crypto.getRandomBytesAsync(32), (byte) => byte.toString(16).padStart(2, "0")).join("");
      loginUrl.searchParams.set("platform", "mobile");
      loginUrl.searchParams.set("mobile_state", state);
      const result = await WebBrowser.openAuthSessionAsync(loginUrl.toString(), MOBILE_AUTH_CALLBACK_URL);
      if (result.type !== "success") return;
      await loginWithToken(mobileAuthCallbackToken(result.url, state));
      router.replace("/");
    } catch {
      setError(t("errors.sign_in_failed"));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <SafeAreaView className="flex-1 bg-background">
      <View className="flex-1 justify-center px-6 gap-6">
        <View className="items-center gap-3">
          <MulticaLogo size={32} />
          <Text className="text-2xl font-semibold text-foreground">{t("login.title")}</Text>
          <Text className="text-sm text-muted-foreground text-center">{t("login.subtitle")}</Text>
        </View>
        {error && <Text accessibilityRole="alert" className="text-sm text-destructive">{error}</Text>}
        <Button size="lg" disabled={submitting} onPress={onSubmit}>
          <Text>{submitting ? t("login.signing_in") : t("login.sso")}</Text>
        </Button>
      </View>
    </SafeAreaView>
  );
}
