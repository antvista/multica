package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/multica-ai/multica/server/internal/testutil"
)

func completionSummaryMigration(t *testing.T, name string) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("..", "..", "migrations", name+".up.sql"))
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestCompletionSummaryAppliedMigrationsKeepOriginalShape(t *testing.T) {
	create := completionSummaryMigration(t, "633_completion_summary")
	settings := strings.Split(create, "CREATE TABLE completion_summary_delivery")[0]
	if strings.Contains(settings, "installation_id") {
		t.Fatal("binding column must be added by an upgrade, not by editing applied migration 633")
	}
	if !strings.Contains(completionSummaryMigration(t, "634_completion_summary_settings_key"), "(workspace_id, agent_id);") {
		t.Fatal("applied settings index was rewritten")
	}
	if !strings.Contains(completionSummaryMigration(t, "638_completion_summary_latest"), "(workspace_id, agent_id, created_at DESC, id DESC);") {
		t.Fatal("applied delivery index was rewritten")
	}
	upgrade := completionSummaryMigration(t, "639_completion_summary_binding")
	if !strings.Contains(upgrade, "ADD COLUMN IF NOT EXISTS installation_id") || !strings.Contains(upgrade, "s.target_id = m.target_id") || !strings.Contains(upgrade, "WHERE installation_id IS NULL AND enabled") {
		t.Fatal("upgrade must preserve verified original targets and disable unmappable settings")
	}
}

func TestCompletionSummaryBindingUpgradesInstalledTables(t *testing.T) {
	if os.Getenv("MULTICA_RUN_COMPLETION_SUMMARY_MIGRATION_TESTS") != "1" {
		t.Skip("requires explicit isolated-database migration test authorization")
	}
	dbURL := os.Getenv("DATABASE_URL")
	if dbURL == "" {
		t.Fatal("DATABASE_URL must identify an authorized isolated test database")
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	admin, err := pgxpool.New(ctx, dbURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(admin.Close)
	schema := "summary_binding_upgrade_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	quoted := pgx.Identifier{schema}.Sanitize()
	if _, err = admin.Exec(ctx, "CREATE SCHEMA "+quoted); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		cleanupCtx, cleanupCancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cleanupCancel()
		if _, err := admin.Exec(cleanupCtx, "DROP SCHEMA "+quoted+" CASCADE"); err != nil {
			t.Errorf("cleanup owned schema: %v", err)
		}
	})
	config, err := pgxpool.ParseConfig(dbURL)
	if err != nil {
		t.Fatal(err)
	}
	config.ConnConfig.RuntimeParams["search_path"] = schema
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	for _, sql := range []string{
		`CREATE TABLE channel_installation (id UUID NOT NULL DEFAULT gen_random_uuid(), workspace_id UUID NOT NULL, agent_id UUID NOT NULL, channel_type TEXT NOT NULL)`,
		`CREATE TABLE chat_session (id UUID NOT NULL DEFAULT gen_random_uuid(), workspace_id UUID NOT NULL, agent_id UUID NOT NULL)`,
		`CREATE TABLE channel_chat_session_binding (id UUID NOT NULL DEFAULT gen_random_uuid(), chat_session_id UUID NOT NULL, installation_id UUID NOT NULL, channel_type TEXT NOT NULL)`,
	} {
		if _, err := pool.Exec(ctx, sql); err != nil {
			t.Fatal(err)
		}
	}
	for _, name := range []string{"633_completion_summary", "634_completion_summary_settings_key", "635_completion_summary_delivery_key", "636_completion_summary_delivery_id", "637_completion_summary_pending", "638_completion_summary_latest"} {
		if _, err := pool.Exec(ctx, completionSummaryMigration(t, name)); err != nil {
			t.Fatalf("old schema %s: %v", name, err)
		}
	}
	ws, agent := uuid.NewString(), uuid.NewString()
	rows := testutil.New(pool, ws, uuid.NewString())
	bind := func(kind string) (string, string) {
		session := rows.Insert(t, "chat_session", testutil.Cols{"workspace_id": ws, "agent_id": agent})
		installation := rows.Insert(t, "channel_installation", testutil.Cols{"workspace_id": ws, "agent_id": agent, "channel_type": kind})
		rows.Insert(t, "channel_chat_session_binding", testutil.Cols{"chat_session_id": session, "installation_id": installation, "channel_type": kind})
		return session, installation
	}
	target, installation := bind("feishu")
	secondTarget, secondInstallation := bind("wecom")
	rows.InsertNoID(t, "agent_completion_summary", testutil.Cols{"workspace_id": ws, "agent_id": agent, "enabled": true, "target_id": target, "enabled_at": testutil.Raw("now() - interval '1 hour'")}, "workspace_id=$1 AND agent_id=$2", ws, agent)
	missingAgent, missingTarget := uuid.NewString(), uuid.NewString()
	rows.InsertNoID(t, "agent_completion_summary", testutil.Cols{"workspace_id": ws, "agent_id": missingAgent, "enabled": true, "target_id": missingTarget, "enabled_at": testutil.Raw("now() - interval '1 hour'")}, "workspace_id=$1 AND agent_id=$2", ws, missingAgent)
	unconfigured := uuid.NewString()
	rows.InsertNoID(t, "agent_completion_summary", testutil.Cols{"workspace_id": ws, "agent_id": unconfigured, "enabled": false}, "workspace_id=$1 AND agent_id=$2", ws, unconfigured)
	var originalEnabledAt time.Time
	rows.QueryRow(t, "SELECT enabled_at FROM agent_completion_summary WHERE agent_id=$1", agent).Scan(&originalEnabledAt)
	for _, name := range []string{"639_completion_summary_binding", "640_completion_summary_binding_key", "641_completion_summary_legacy_key", "642_completion_summary_binding_latest", "643_completion_summary_legacy_latest"} {
		if _, err := pool.Exec(ctx, completionSummaryMigration(t, name)); err != nil {
			t.Fatalf("upgrade %s: %v", name, err)
		}
	}
	var gotInstallation, gotTarget string
	var enabled bool
	var enabledAt time.Time
	rows.QueryRow(t, "SELECT installation_id,target_id,enabled,enabled_at FROM agent_completion_summary WHERE agent_id=$1", agent).Scan(&gotInstallation, &gotTarget, &enabled, &enabledAt)
	if gotInstallation != installation || gotTarget != target || !enabled || !enabledAt.Equal(originalEnabledAt) {
		t.Fatalf("original target/opt-in changed: installation=%s target=%s enabled=%v time=%v", gotInstallation, gotTarget, enabled, enabledAt)
	}
	var unmapped pgtype.UUID
	var retainedTarget string
	var clearedTime pgtype.Timestamptz
	rows.QueryRow(t, "SELECT installation_id,target_id,enabled,enabled_at FROM agent_completion_summary WHERE agent_id=$1", missingAgent).Scan(&unmapped, &retainedTarget, &enabled, &clearedTime)
	if unmapped.Valid || retainedTarget != missingTarget || enabled || clearedTime.Valid {
		t.Fatal("unverified original setting was not retained and disabled")
	}
	if rows.Count(t, "SELECT count(*) FROM agent_completion_summary") != 3 {
		t.Fatal("upgrade copied or deleted settings")
	}
	if _, err := pool.Exec(ctx, completionSummaryMigration(t, "639_completion_summary_binding")); err != nil {
		t.Fatalf("idempotent upgrade: %v", err)
	}
	rows.InsertNoID(t, "agent_completion_summary", testutil.Cols{"workspace_id": ws, "agent_id": agent, "installation_id": secondInstallation, "enabled": true, "target_id": secondTarget, "enabled_at": testutil.Raw("now()")}, "workspace_id=$1 AND agent_id=$2 AND installation_id=$3", ws, agent, secondInstallation)
	if rows.Count(t, "SELECT count(*) FROM agent_completion_summary WHERE agent_id=$1", agent) != 2 {
		t.Fatal("upgraded uniqueness did not allow independent channel bindings")
	}
}
