package main

import (
	"context"
	"errors"
	"fmt"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestSkillPrimaryIndexesRealUpgradeRollbackAndRecovery(t *testing.T) {
	if os.Getenv("MULTICA_RUN_SKILL_PK_DB_TESTS") != "1" {
		t.Skip("requires isolated schema create/write/cleanup approval")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	admin := openTestPool(t)
	schema := fmt.Sprintf("skill_pk_repair_%d", time.Now().UnixNano())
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
	cfg.MaxConns = 1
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
		if _, err := pool.Exec(ctx, "CREATE TABLE "+item.table+" ("+item.column+" UUID PRIMARY KEY, payload JSONB NOT NULL)"); err != nil {
			t.Fatal(err)
		}
		if _, err := pool.Exec(ctx, "INSERT INTO "+item.table+" VALUES ('00000000-0000-0000-0000-000000000001','{\"v\":1}'),('00000000-0000-0000-0000-000000000002','{\"v\":2}')"); err != nil {
			t.Fatal(err)
		}
		candidate := item.table + "_primary_candidate_idx"
		if _, err := pool.Exec(ctx, "CREATE UNIQUE INDEX CONCURRENTLY "+candidate+" ON "+item.table+" ((true))"); err == nil {
			t.Fatal("expected duplicate build failure")
		}
		if err := preMigrationHooks[item.build](ctx, pool); err != nil {
			t.Fatal(err)
		}
		apply := func(v, d string) {
			t.Helper()
			b, err := os.ReadFile(filepath.Join("..", "..", "migrations", v+"."+d+".sql"))
			if err != nil {
				t.Fatal(err)
			}
			if _, err = pool.Exec(ctx, string(b)); err != nil {
				t.Fatalf("%s %s: %v", v, d, err)
			}
		}
		verify := func(name string) {
			t.Helper()
			var constraints, count int
			var valid bool
			if err := pool.QueryRow(ctx, "SELECT count(*),bool_and(i.indisvalid) FROM pg_constraint k JOIN pg_index i ON i.indexrelid=k.conindid WHERE k.conrelid=to_regclass($1) AND k.contype='p' AND k.conname=$2", item.table, name).Scan(&constraints, &valid); err != nil || constraints != 1 || !valid {
				t.Fatalf("invalid primary: %v", err)
			}
			if err := pool.QueryRow(ctx, "SELECT count(*) FROM "+item.table+" WHERE payload IN ('{\"v\":1}'::jsonb,'{\"v\":2}'::jsonb)").Scan(&count); err != nil || count != 2 {
				t.Fatal("snapshot changed")
			}
			_, err := pool.Exec(ctx, "INSERT INTO "+item.table+" VALUES ('00000000-0000-0000-0000-000000000001','{}')")
			var pgerr *pgconn.PgError
			if !errors.As(err, &pgerr) || pgerr.Code != "23505" {
				t.Fatalf("duplicate was not blocked: %v", err)
			}
		}
		apply(item.build, "up")
		apply(item.switcher, "up")
		apply(item.restore, "up")
		verify(item.table + "_primary_v2")
		restore := item.table + "_primary_restore_idx"
		if _, err := pool.Exec(ctx, "CREATE UNIQUE INDEX CONCURRENTLY "+restore+" ON "+item.table+" ((true))"); err == nil {
			t.Fatal("expected rollback build failure")
		}
		if err := preRollbackHooks[item.restore](ctx, pool); err != nil {
			t.Fatal(err)
		}
		apply(item.restore, "down")
		apply(item.switcher, "down")
		apply(item.build, "down")
		verify(item.table + "_pkey")
		apply(item.build, "up")
		apply(item.switcher, "up")
		apply(item.restore, "up")
		verify(item.table + "_primary_v2")
	}
}

func TestSkillPrimaryIndexForwardRepairHasSafeRollback(t *testing.T) {
	for _, item := range []struct{ build, switcher, restore, table, column string }{
		{"618_skill_version_primary_index", "619_skill_version_primary_switch", "620_skill_version_primary_rollback", "skill_version", "id"},
		{"621_task_skill_selection_primary_index", "622_task_skill_selection_primary_switch", "623_task_skill_selection_primary_rollback", "task_skill_selection", "task_id"},
		{"624_task_skill_preparation_primary_index", "625_task_skill_preparation_primary_switch", "626_task_skill_preparation_primary_rollback", "task_skill_preparation", "id"},
	} {
		t.Run(item.table, func(t *testing.T) {
			read := func(version, direction string) string {
				t.Helper()
				v, err := os.ReadFile(filepath.Join("..", "..", "migrations", version+"."+direction+".sql"))
				if err != nil {
					t.Fatal(err)
				}
				return string(v)
			}
			index := item.table + "_primary_candidate_idx"
			restore := item.table + "_primary_restore_idx"
			up := read(item.build, "up")
			if !strings.Contains(up, "CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "+index) || !strings.Contains(up, "("+item.column+")") {
				t.Fatal("primary replacement is not concurrent")
			}
			if concurrentIndexCleanups[item.build] != index {
				t.Fatal("missing forward retry cleanup")
			}
			attach := read(item.switcher, "up")
			if !strings.Contains(attach, "PRIMARY KEY USING INDEX "+index) || !strings.Contains(attach, "DROP CONSTRAINT "+item.table+"_pkey") {
				t.Fatal("primary switch is incomplete")
			}
			down := read(item.restore, "down")
			if !strings.Contains(down, "CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "+restore) {
				t.Fatal("rollback cannot rebuild original primary concurrently")
			}
			if concurrentDownIndexCleanups[item.restore] != restore {
				t.Fatal("missing rollback retry cleanup")
			}
			if !strings.Contains(read(item.switcher, "down"), "PRIMARY KEY USING INDEX "+restore) {
				t.Fatal("rollback does not restore original constraint")
			}
			if !strings.Contains(read(item.build, "down"), "DROP INDEX CONCURRENTLY IF EXISTS "+index) {
				t.Fatal("candidate cleanup missing")
			}
		})
	}
}
