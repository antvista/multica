package main

import (
	"fmt"
	"io"
	"strconv"
	"strings"

	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/database"
)

func writeConfigCheck(out io.Writer, get func(string) string) int {
	blocked := 0
	writeFailed := false
	report := func(status, id, message string) {
		if status == "BLOCK" {
			blocked++
		}
		if _, err := fmt.Fprintf(out, "[%s] %s: %s\n", status, id, message); err != nil {
			writeFailed = true
		}
	}
	if _, err := fmt.Fprintln(out, "Static configuration check for a controlled Web MVP. No runtime services are contacted."); err != nil {
		writeFailed = true
	}
	production := strings.EqualFold(strings.TrimSpace(get("APP_ENV")), "production")
	if production {
		report("OK", "APP_ENV", "Production environment is explicitly selected.")
	} else {
		report("BLOCK", "APP_ENV", "Set APP_ENV=production before releasing to users.")
	}
	if auth.ValidateJWTSecret(get("JWT_SECRET")) != nil {
		report("BLOCK", "JWT_SECRET", "JWT_SECRET is empty or a known insecure default.")
	} else {
		report("OK", "JWT_SECRET", "No known default detected; secret randomness is not verified.")
	}
	if strings.TrimSpace(get("MULTICA_DEV_VERIFICATION_CODE")) == "" {
		report("OK", "DEV_VERIFICATION_CODE", "No development verification code configured.")
	} else if production {
		report("WARN", "DEV_VERIFICATION_CODE", "Configured development code is ignored in production; remove it from release configuration.")
	} else {
		report("BLOCK", "DEV_VERIFICATION_CODE", "Development verification code must not be enabled for release.")
	}
	signup := get("ALLOW_SIGNUP")
	switch {
	case signup != "" && signup != "true" && signup != "false":
		report("BLOCK", "SIGNUP_POLICY", "ALLOW_SIGNUP must be exactly true or false; other values do not disable signup.")
	case signup == "false":
		report("OK", "SIGNUP_POLICY", "Unrestricted signup is disabled; invitations and allowlists still require operator review.")
	case len(splitAndTrim(get("ALLOWED_EMAILS"))) > 0 || len(splitAndTrim(get("ALLOWED_EMAIL_DOMAINS"))) > 0:
		report("OK", "SIGNUP_POLICY", "A signup allowlist is configured; allowed identities and existing users are not audited.")
	default:
		report("BLOCK", "SIGNUP_POLICY", "Signup is unrestricted. Disable signup or configure a controlled allowlist.")
	}
	if strings.TrimSpace(get("SMTP_HOST")) != "" {
		port := strings.TrimSpace(get("SMTP_PORT"))
		if port == "" {
			port = "25"
		}
		n, err := strconv.Atoi(port)
		from := strings.TrimSpace(get("SMTP_FROM_EMAIL"))
		if from == "" {
			from = strings.TrimSpace(get("RESEND_FROM_EMAIL"))
		}
		if err != nil || n < 1 || n > 65535 || from == "" {
			report("BLOCK", "EMAIL_BACKEND", "SMTP requires a valid port and SMTP_FROM_EMAIL or RESEND_FROM_EMAIL.")
		} else {
			report("OK", "EMAIL_BACKEND", "SMTP configuration is present; delivery and authentication are not verified.")
		}
	} else if strings.TrimSpace(get("RESEND_API_KEY")) != "" {
		report("OK", "EMAIL_BACKEND", "Email API configuration is present; credentials and delivery are not verified.")
	} else {
		report("BLOCK", "EMAIL_BACKEND", "No email backend configured; the development fallback prints verification codes to logs.")
	}
	cluster := false
	clusterErr := false
	if raw := get("REDIS_CLUSTER_MODE"); raw != "" {
		var err error
		cluster, err = strconv.ParseBool(raw)
		clusterErr = err != nil
	}
	if clusterErr {
		report("BLOCK", "REDIS_CONFIG", "REDIS_CLUSTER_MODE is not a valid boolean.")
	} else if strings.TrimSpace(get("REDIS_URL")) == "" {
		report("BLOCK", "REDIS_CONFIG", "REDIS_URL is missing; Redis-backed authentication rate limiting is disabled.")
	} else if _, err := database.NewRedisOptions(database.RedisConfig{URL: get("REDIS_URL"), ClusterMode: cluster}); err != nil {
		report("BLOCK", "REDIS_CONFIG", "Redis configuration cannot be parsed; check URL and cluster settings.")
	} else {
		report("OK", "REDIS_CONFIG", "Redis configuration parses; connectivity and effective rate limiting are not verified.")
	}
	report("UNVERIFIED", "RUNTIME_SERVICES", "Email delivery, Redis availability and ingress limits require runtime verification; authentication rate limiting can fail open on Redis errors.")
	report("UNVERIFIED", "AGENT_EXECUTION", "Agent/Daemon credentials, filesystem/network isolation and production action permissions require operator verification; this check does not run an Agent.")
	if _, err := fmt.Fprintf(out, "Static configuration blockers: %d. This result is not release authorization.\n", blocked); err != nil {
		writeFailed = true
	}
	if blocked > 0 || writeFailed {
		return 1
	}
	return 0
}
