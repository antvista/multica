package migrations

import (
	"context"
	"errors"
	"os"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

func TestIssueReviewConclusionRepair(t *testing.T) {
	url := os.Getenv("DATABASE_URL")
	if url == "" {
		t.Skip("requires isolated PostgreSQL DATABASE_URL")
	}
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(ctx)
	for _, existing := range []string{"", "approved", "confirmed"} {
		t.Run("existing="+existing, func(t *testing.T) {
			tx, err := conn.Begin(ctx)
			if err != nil {
				t.Fatal(err)
			}
			defer tx.Rollback(ctx)
			_, err = tx.Exec(ctx, `CREATE TEMP TABLE issue_review_decision (conclusion text NOT NULL);`)
			if err != nil {
				t.Fatal(err)
			}
			if existing != "confirmed" {
				_, err = tx.Exec(ctx, `ALTER TABLE issue_review_decision ADD CONSTRAINT issue_review_decision_conclusion_check CHECK(conclusion IN ('approved','changes_requested','insufficient_evidence'))`)
			} else {
				_, err = tx.Exec(ctx, `ALTER TABLE issue_review_decision ADD CONSTRAINT issue_review_decision_conclusion_check CHECK(conclusion IN ('confirmed','partially_confirmed','evidence_insufficient'))`)
			}
			if err != nil {
				t.Fatal(err)
			}
			if existing != "" {
				if _, err = tx.Exec(ctx, `INSERT INTO issue_review_decision VALUES($1)`, existing); err != nil {
					t.Fatal(err)
				}
			}
			migration := readMigrationFile(t, "608_issue_review_decision_conclusion_check.up.sql")
			if _, err = tx.Exec(ctx, "SAVEPOINT repair"); err != nil {
				t.Fatal(err)
			}
			_, err = tx.Exec(ctx, migration)
			if existing == "approved" {
				var pgErr *pgconn.PgError
				if !errors.As(err, &pgErr) || pgErr.Code != "23514" {
					t.Fatalf("legacy row must fail closed: %v", err)
				}
				if _, err = tx.Exec(ctx, "ROLLBACK TO SAVEPOINT repair"); err != nil {
					t.Fatal(err)
				}
				var value string
				if err = tx.QueryRow(ctx, `SELECT conclusion FROM issue_review_decision`).Scan(&value); err != nil || value != "approved" {
					t.Fatalf("legacy row changed: %q %v", value, err)
				}
				if _, err = tx.Exec(ctx, `INSERT INTO issue_review_decision VALUES('changes_requested')`); err != nil {
					t.Fatalf("original constraint not preserved: %v", err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if _, err = tx.Exec(ctx, migration); err != nil {
				t.Fatalf("repeat migration: %v", err)
			}
			if _, err = tx.Exec(ctx, readMigrationFile(t, "608_issue_review_decision_conclusion_check.down.sql")); err != nil {
				t.Fatal(err)
			}
			for _, value := range []string{"confirmed", "partially_confirmed", "evidence_insufficient"} {
				if _, err = tx.Exec(ctx, `INSERT INTO issue_review_decision VALUES($1)`, value); err != nil {
					t.Fatalf("canonical value %s rejected: %v", value, err)
				}
			}
			_, err = tx.Exec(ctx, `INSERT INTO issue_review_decision VALUES('approved')`)
			var pgErr *pgconn.PgError
			if !errors.As(err, &pgErr) || pgErr.Code != "23514" {
				t.Fatalf("obsolete conclusion accepted: %v", err)
			}
		})
	}
}
