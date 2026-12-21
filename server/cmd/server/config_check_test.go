package main

import (
	"bytes"
	"context"
	"errors"
	"net"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"
)

func configCheckTestEnv() map[string]string {
	return map[string]string{
		"APP_ENV":        "production",
		"JWT_SECRET":     "test-only-non-default-jwt-secret",
		"ALLOW_SIGNUP":   "false",
		"RESEND_API_KEY": "test-only-mail-secret",
		"REDIS_URL":      "redis://user:test-only-redis-secret@127.0.0.1:6379/0",
	}
}

func TestConfigCheckReportsStaticBlockers(t *testing.T) {
	cases := []struct {
		name, key, value, diagnostic string
		wantExit                     int
	}{
		{"configured", "APP_ENV", "production", "[OK] APP_ENV", 0},
		{"normalized production", "APP_ENV", " PRODUCTION ", "[OK] APP_ENV", 0},
		{"missing environment", "APP_ENV", "", "[BLOCK] APP_ENV", 1},
		{"development", "APP_ENV", "development", "[BLOCK] APP_ENV", 1},
		{"empty jwt", "JWT_SECRET", "", "[BLOCK] JWT_SECRET", 1},
		{"default jwt", "JWT_SECRET", "change-me-in-production", "[BLOCK] JWT_SECRET", 1},
		{"dev code ignored in production", "MULTICA_DEV_VERIFICATION_CODE", "test-only-code", "[WARN] DEV_VERIFICATION_CODE", 0},
		{"open signup", "ALLOW_SIGNUP", "true", "[BLOCK] SIGNUP_POLICY", 1},
		{"missing signup", "ALLOW_SIGNUP", "", "[BLOCK] SIGNUP_POLICY", 1},
		{"invalid signup", "ALLOW_SIGNUP", "FALSE", "[BLOCK] SIGNUP_POLICY", 1},
		{"no email", "RESEND_API_KEY", "", "[BLOCK] EMAIL_BACKEND", 1},
		{"no redis", "REDIS_URL", "", "[BLOCK] REDIS_CONFIG", 1},
		{"invalid redis", "REDIS_URL", "redis://test-only-url-secret@host:invalid", "[BLOCK] REDIS_CONFIG", 1},
		{"invalid cluster flag", "REDIS_CLUSTER_MODE", "invalid-secret-flag", "[BLOCK] REDIS_CONFIG", 1},
		{"multiple standalone seeds", "REDIS_URL", "redis://host:6379,other:6380", "[BLOCK] REDIS_CONFIG", 1},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			env := configCheckTestEnv()
			env[tc.key] = tc.value
			var out bytes.Buffer
			code := writeConfigCheck(&out, func(key string) string { return env[key] })
			if code != tc.wantExit || !strings.Contains(out.String(), tc.diagnostic) {
				t.Fatalf("exit=%d, want=%d; missing %s in %s", code, tc.wantExit, tc.diagnostic, out.String())
			}
			for _, limit := range []string{"[UNVERIFIED] RUNTIME_SERVICES", "[UNVERIFIED] AGENT_EXECUTION"} {
				if !strings.Contains(out.String(), limit) {
					t.Fatalf("missing verification limitation: %s", limit)
				}
			}
			for _, secret := range []string{"test-only-", "invalid-secret-flag"} {
				if strings.Contains(out.String(), secret) {
					t.Fatalf("diagnostics exposed input: %s", out.String())
				}
			}
		})
	}
}

func TestConfigCheckRestrictedSignupAndSMTP(t *testing.T) {
	for _, key := range []string{"ALLOWED_EMAILS", "ALLOWED_EMAIL_DOMAINS"} {
		env := configCheckTestEnv()
		env["ALLOW_SIGNUP"] = ""
		env[key] = "test-only-allowlist.example"
		var out bytes.Buffer
		if code := writeConfigCheck(&out, func(k string) string { return env[k] }); code != 0 {
			t.Fatalf("configured signup restriction not recognized: %s", out.String())
		}
		if strings.Contains(out.String(), env[key]) {
			t.Fatal("signup list exposed")
		}
	}
	for _, tc := range []struct {
		port, from string
		wantExit   int
	}{
		{"", "test-only-sender@example.test", 0},
		{"587", "test-only-sender@example.test", 0},
		{"65536", "test-only-sender@example.test", 1},
		{"test-only-bad-port", "test-only-sender@example.test", 1},
		{"587", "", 1},
	} {
		env := configCheckTestEnv()
		env["SMTP_HOST"] = "test-only-smtp.example"
		env["SMTP_PORT"] = tc.port
		env["SMTP_FROM_EMAIL"] = tc.from
		var out bytes.Buffer
		if code := writeConfigCheck(&out, func(k string) string { return env[k] }); code != tc.wantExit {
			t.Fatalf("SMTP exit %d, want %d: %s", code, tc.wantExit, out.String())
		}
		if strings.Contains(out.String(), "test-only-") {
			t.Fatal("SMTP configuration exposed")
		}
	}
}

func TestConfigCheckExitsBeforeServiceStartup(t *testing.T) {
	buildCtx, cancelBuild := context.WithTimeout(context.Background(), time.Minute)
	defer cancelBuild()
	binary := t.TempDir() + "/server"
	build := exec.CommandContext(buildCtx, "go", "build", "-o", binary, ".")
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatalf("build real server: %v %s", err, out)
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	for _, tc := range []struct {
		name, appEnv, extra string
		wantExit            int
	}{
		{"valid static config", "production", "", 0},
		{"invalid static config", "development", "", 1},
		{"unexpected arguments", "production", "1", 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			args := []string{"--check-config"}
			if tc.extra != "" {
				args = append(args, "unexpected")
			}
			cmd := exec.CommandContext(ctx, binary, args...)
			cmd.Dir = t.TempDir()
			cmd.Env = []string{"PATH=" + os.Getenv("PATH")}
			env := configCheckTestEnv()
			env["APP_ENV"] = tc.appEnv
			env["DATABASE_URL"] = "postgres://user:test-only-db-secret@" + listener.Addr().String() + "/database"
			env["REDIS_URL"] = "redis://user:test-only-redis-secret@" + listener.Addr().String()
			env["MULTICA_FEATURE_FLAGS_FILE"] = "must-not-read-missing.yaml"
			env["MULTICA_TRUSTED_PROXIES"] = "https://test-only-init-secret@invalid.example"
			for k, v := range env {
				cmd.Env = append(cmd.Env, k+"="+v)
			}
			out, runErr := cmd.CombinedOutput()
			code := 0
			if runErr != nil {
				var exitErr *exec.ExitError
				if !errors.As(runErr, &exitErr) {
					t.Fatal(runErr)
				}
				code = exitErr.ExitCode()
			}
			if ctx.Err() != nil || code != tc.wantExit {
				t.Fatalf("check did not exit correctly: %d/%d %s", code, tc.wantExit, out)
			}
			if strings.Contains(string(out), "test-only-") || strings.Contains(string(out), "must-not-read") {
				t.Fatalf("configuration leaked: %s", out)
			}
			entries, err := os.ReadDir(cmd.Dir)
			if err != nil || len(entries) != 0 {
				t.Fatalf("check wrote files: %v %v", entries, err)
			}
		})
	}
	if err := listener.(*net.TCPListener).SetDeadline(time.Now().Add(50 * time.Millisecond)); err != nil {
		t.Fatal(err)
	}
	if conn, err := listener.Accept(); err == nil {
		conn.Close()
		t.Fatal("configuration check contacted a runtime service")
	}
}
