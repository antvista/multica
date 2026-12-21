package main

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func init() {
	for _, item := range []struct{ version, table, column string }{
		{"619_skill_version_primary_switch", "skill_version", "id"},
		{"622_task_skill_selection_primary_switch", "task_skill_selection", "task_id"},
		{"625_task_skill_preparation_primary_switch", "task_skill_preparation", "id"},
	} {
		preMigrationHooks[item.version] = skillPrimaryRecovery(item.table, item.column, false)
		preRollbackHooks[item.version] = skillPrimaryRecovery(item.table, item.column, true)
		upMigrationConditions[item.version] = skillPrimarySwitchCondition(item.table, item.column, false)
		downMigrationConditions[item.version] = skillPrimarySwitchCondition(item.table, item.column, true)
	}
}

func skillPrimaryState(ctx context.Context, q rowQuerier, table, column string) (schema, current string, err error) {
	var valid bool
	err = q.QueryRow(ctx, `SELECT n.nspname,k.conname,i.indisvalid AND i.indisunique AND cardinality(k.conkey)=1 AND a.attname=$2
 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 JOIN pg_constraint k ON k.conrelid=c.oid AND k.contype='p'
 JOIN pg_index i ON i.indexrelid=k.conindid
 JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum=k.conkey[1]
 WHERE c.oid=to_regclass($1)`, table, column).Scan(&schema, &current, &valid)
	if err != nil {
		return "", "", fmt.Errorf("inspect primary of %s: %w", table, err)
	}
	if !valid || (current != table+"_pkey" && current != table+"_primary_v2") {
		return "", "", fmt.Errorf("unexpected primary state for %s", table)
	}
	return schema, current, nil
}

func skillPrimaryTarget(table string, rollback bool) (constraint, index string) {
	if rollback {
		return table + "_pkey", table + "_primary_restore_idx"
	}
	return table + "_primary_v2", table + "_primary_candidate_idx"
}

func skillPrimaryRecovery(table, column string, rollback bool) preMigrationHook {
	return func(ctx context.Context, pool *pgxpool.Pool) error {
		schema, current, err := skillPrimaryState(ctx, pool, table, column)
		if err != nil {
			return err
		}
		target, index := skillPrimaryTarget(table, rollback)
		if current == target {
			return nil
		}
		qualifiedIndex := pgx.Identifier{schema, index}.Sanitize()
		qualifiedTable := pgx.Identifier{schema, table}.Sanitize()
		if err := cleanupInvalidConcurrentIndexHook(qualifiedIndex)(ctx, pool); err != nil {
			return err
		}
		// A direction change may skip the earlier build step already in the ledger.
		if _, err := pool.Exec(ctx, "CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "+pgx.Identifier{index}.Sanitize()+" ON "+qualifiedTable+" ("+pgx.Identifier{column}.Sanitize()+")"); err != nil {
			return err
		}
		var valid bool
		err = pool.QueryRow(ctx, `SELECT i.indisvalid AND i.indisunique AND i.indnkeyatts=1 AND i.indnatts=1 AND i.indpred IS NULL AND i.indexprs IS NULL AND a.attname=$3
 FROM pg_index i JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=i.indkey[0]
 WHERE i.indexrelid=to_regclass($1) AND i.indrelid=to_regclass($2)`, qualifiedIndex, qualifiedTable, column).Scan(&valid)
		if err != nil || !valid {
			return fmt.Errorf("invalid replacement index %s: %v", index, err)
		}
		return nil
	}
}

func skillPrimarySwitchCondition(table, column string, rollback bool) migrationCondition {
	return func(ctx context.Context, conn *pgxpool.Conn) (bool, string, error) {
		_, current, err := skillPrimaryState(ctx, conn, table, column)
		if err != nil {
			return false, "", err
		}
		target, _ := skillPrimaryTarget(table, rollback)
		if current == target {
			return false, "primary switch already committed; reconcile migration ledger", nil
		}
		return true, "", nil
	}
}
