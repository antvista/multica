package main

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func TestSkillPrimaryRunnerRecoversPartialDirectionAndLedgerGap(t *testing.T) {
	if os.Getenv("MULTICA_RUN_SKILL_PK_DB_TESTS") != "1" {
		t.Skip("requires isolated schema authorization")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	admin := openTestPool(t)
	schema := fmt.Sprintf("skill_pk_recovery_%d", time.Now().UnixNano())
	quoted := pgx.Identifier{schema}.Sanitize()
	if _, err := admin.Exec(ctx, "CREATE SCHEMA "+quoted); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if _, err := admin.Exec(context.Background(), "DROP SCHEMA "+quoted+" CASCADE"); err != nil {
			t.Errorf("cleanup own schema: %v", err)
		}
	}()
	cfg, err := pgxpool.ParseConfig(testDatabaseURL())
	if err != nil {
		t.Fatal(err)
	}
	cfg.ConnConfig.RuntimeParams["search_path"] = schema
	cfg.MaxConns = 2
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	items := []struct{ build, switcher, restore, table, column string }{
		{"618_skill_version_primary_index", "619_skill_version_primary_switch", "620_skill_version_primary_rollback", "skill_version", "id"},
		{"621_task_skill_selection_primary_index", "622_task_skill_selection_primary_switch", "623_task_skill_selection_primary_rollback", "task_skill_selection", "task_id"},
		{"624_task_skill_preparation_primary_index", "625_task_skill_preparation_primary_switch", "626_task_skill_preparation_primary_rollback", "task_skill_preparation", "id"},
	}
	for _, item := range items {
		t.Run(item.table, func(t *testing.T) {
			if _, err := pool.Exec(ctx, "CREATE TABLE "+item.table+" ("+item.column+" UUID PRIMARY KEY,payload TEXT NOT NULL); INSERT INTO "+item.table+" VALUES ('00000000-0000-0000-0000-000000000001','unchanged')"); err != nil {
				t.Fatal(err)
			}
			run := func(direction string, versions ...string) {
				t.Helper()
				files := make([]string, len(versions))
				for i, v := range versions {
					files[i] = filepath.Join("..", "..", "migrations", v+"."+direction+".sql")
				}
				hooks := preMigrationHooks
				conditions := upMigrationConditions
				if direction == "down" {
					hooks = preRollbackHooks
					conditions = downMigrationConditions
				}
				if err := runMigrations(ctx, pool, runOptions{Direction: direction, Files: files, SchemaMigrationsTable: schema + ".schema_migrations", AdvisoryLockKey: time.Now().UnixNano(), Hooks: hooks, Conditions: conditions}); err != nil {
					t.Fatal(err)
				}
			}
			run("up", item.build, item.switcher)
			run("down", item.restore, item.switcher)
			run("up", item.build, item.switcher, item.restore)
			if _, err := pool.Exec(ctx, "DELETE FROM schema_migrations WHERE version=$1", item.switcher); err != nil {
				t.Fatal(err)
			}
			run("up", item.switcher)
			down, err := os.ReadFile(filepath.Join("..", "..", "migrations", item.restore+".down.sql"))
			if err != nil {
				t.Fatal(err)
			}
			if _, err := pool.Exec(ctx, string(down)); err != nil {
				t.Fatal(err)
			}
			down, err = os.ReadFile(filepath.Join("..", "..", "migrations", item.switcher+".down.sql"))
			if err != nil {
				t.Fatal(err)
			}
			if _, err := pool.Exec(ctx, string(down)); err != nil {
				t.Fatal(err)
			}
			run("down", item.restore, item.switcher, item.build)
			var payload string
			if err := pool.QueryRow(ctx, "SELECT payload FROM "+item.table).Scan(&payload); err != nil || payload != "unchanged" {
				t.Fatal("data changed")
			}
			run("up", item.build, item.switcher, item.restore)
		})
	}
}
