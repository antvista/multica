package service

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type agentDraftBeginHook func(context.Context) (pgx.Tx, error)

func (f agentDraftBeginHook) Begin(ctx context.Context) (pgx.Tx, error) { return f(ctx) }

type agentDraftCommitHook struct {
	pgx.Tx
	afterCommit func()
}

func (tx agentDraftCommitHook) Commit(ctx context.Context) error {
	if err := tx.Tx.Commit(ctx); err != nil {
		return err
	}
	tx.afterCommit()
	return nil
}

type agentDraftInsertFailureTx struct {
	pgx.Tx
}

func (tx agentDraftInsertFailureTx) QueryRow(ctx context.Context, sql string, args ...any) pgx.Row {
	if strings.Contains(sql, "INSERT INTO agent_task_queue") {
		return tx.Tx.QueryRow(ctx, "SELECT 1 / 0")
	}
	return tx.Tx.QueryRow(ctx, sql, args...)
}

func TestAgentDraftAdmission_RerunPreservesPending(t *testing.T) {
	for _, timing := range []string{"already unbound", "unbind before transaction", "unbind after cancellation commit", "replacement insert failure"} {
		t.Run(timing, func(t *testing.T) {
			pool := newResolveOriginatorPool(t)
			ctx := context.Background()
			bootstrap := testutil.New(pool, "", "")
			ws := bootstrap.Workspace(t, "Draft admission", "draft-admission-"+uuid.NewString())
			user := bootstrap.User(t, "Draft owner", uuid.NewString()+"@multica.test")
			fx := testutil.New(pool, ws, user)
			fx.Member(t, ws, user, "owner")
			runtime := fx.Runtime(t, "Original runtime")
			agent := fx.Agent(t, "Historical agent", runtime)
			issue := fx.Issue(t, "Rerun refusal", testutil.Cols{"assignee_type": "agent", "assignee_id": agent})
			pending := fx.Task(t, agent, testutil.Cols{"runtime_id": runtime, "issue_id": issue, "status": "queued"})
			fx.Cleanup(t, `DELETE FROM agent_task_queue WHERE issue_id=$1`, issue)
			q := db.New(pool)
			svc := NewTaskService(q, pool, nil, events.New())
			before, err := q.GetAgentTask(ctx, util.MustParseUUID(pending))
			if err != nil {
				t.Fatal(err)
			}
			if timing == "already unbound" {
				fx.Exec(t, `UPDATE agent SET runtime_id=NULL WHERE id=$1`, agent)
			} else if timing == "unbind after cancellation commit" {
				svc.TxStarter = agentDraftBeginHook(func(ctx context.Context) (pgx.Tx, error) {
					tx, err := pool.Begin(ctx)
					if err != nil {
						return nil, err
					}
					return agentDraftCommitHook{Tx: tx, afterCommit: func() {
						if n := fx.Count(t, `SELECT count(*) FROM agent_task_queue WHERE issue_id=$1 AND status='queued'`, issue); n != 1 {
							t.Errorf("commit exposed cancelled slot without a queued replacement: got %d", n)
						}
						fx.Exec(t, `UPDATE agent SET runtime_id=NULL WHERE id=$1`, agent)
					}}, nil
				})
			} else if timing == "replacement insert failure" {
				svc.TxStarter = agentDraftBeginHook(func(ctx context.Context) (pgx.Tx, error) {
					tx, err := pool.Begin(ctx)
					if err != nil {
						return nil, err
					}
					return agentDraftInsertFailureTx{Tx: tx}, nil
				})
			} else {
				changed := false
				svc.TxStarter = agentDraftBeginHook(func(ctx context.Context) (pgx.Tx, error) {
					if !changed {
						changed = true
						fx.Exec(t, `UPDATE agent SET runtime_id=NULL WHERE id=$1`, agent)
					}
					return pool.Begin(ctx)
				})
			}
			result, err := svc.RerunIssue(ctx, util.MustParseUUID(issue), pgtype.UUID{}, pgtype.UUID{}, util.MustParseUUID(user), false, nil)
			if timing == "unbind after cancellation commit" {
				if result == nil || err != nil {
					t.Fatalf("atomic replacement should commit before later unbinding: result=%v err=%v", result, err)
				}
				if n := fx.Count(t, `SELECT count(*) FROM agent_task_queue WHERE issue_id=$1 AND status='queued'`, issue); n != 1 {
					t.Fatalf("atomic replacement missing after commit: queued=%d", n)
				}
				if _, claimErr := q.ClaimAgentTask(ctx, db.ClaimAgentTaskParams{
					AgentID: util.MustParseUUID(agent), RuntimeID: util.MustParseUUID(runtime),
					PrepareLeaseSecs: 60, RuntimeStaleSecs: RuntimeClaimFreshnessSeconds,
				}); !errors.Is(claimErr, pgx.ErrNoRows) {
					t.Fatalf("unbound replacement claim=%v, want no rows", claimErr)
				}
				return
			}
			if result != nil || err == nil {
				t.Fatalf("refused rerun result=%v err=%v", result, err)
			}
			after, readErr := q.GetAgentTask(ctx, util.MustParseUUID(pending))
			if readErr != nil {
				t.Fatal(readErr)
			}
			if after.Status != before.Status || after.CompletedAt != before.CompletedAt || after.RuntimeID != before.RuntimeID {
				t.Fatalf("rejected rerun mutated original pending task: before=%+v after=%+v", before, after)
			}
			if n := fx.Count(t, `SELECT count(*) FROM agent_task_queue WHERE issue_id=$1`, issue); n != 1 {
				t.Fatalf("refused rerun has %d task records, want original only", n)
			}
		})
	}
}

func TestAgentDraftAdmission_DirectSendRefusesBeforeTransaction(t *testing.T) {
	svc := &TaskService{}
	defer func() {
		if panicValue := recover(); panicValue != nil {
			t.Fatalf("unbound send reached dependencies instead of refusing: %v", panicValue)
		}
	}()
	result, err := svc.SendDirectChatMessage(context.Background(), db.ChatSession{}, db.Agent{}, pgtype.UUID{}, "must not execute", nil, "member", pgtype.UUID{})
	if result != nil || !errors.Is(err, ErrChatTaskAgentNoRuntime) {
		t.Fatalf("want no-runtime refusal, result=%v err=%v", result, err)
	}
}
