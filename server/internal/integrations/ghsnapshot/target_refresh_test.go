package ghsnapshot

import (
	"context"
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestSnapshotRejectsRetargetDuringFetch(t *testing.T) {
	calls := 0
	srv := snapshotServer(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/o/r/pulls/5":
			calls++
			base := "main"
			if calls > 1 {
				base = "release"
			}
			fmt.Fprintf(w, `{"head":{"sha":"sha1"},"base":{"ref":%q},"mergeable":true,"mergeable_state":"clean"}`, base)
		case "/repos/o/r/commits/sha1/check-runs":
			fmt.Fprint(w, `{"total_count":0,"check_runs":[]}`)
		case "/repos/o/r/commits/sha1/status":
			fmt.Fprint(w, `{"total_count":0,"statuses":[]}`)
		default:
			w.WriteHeader(404)
		}
	})
	defer srv.Close()
	snap, err := FetchPRSnapshot(context.Background(), newTestClient(t, srv.URL), 1, "o", "r", 5)
	if err == nil || snap != nil {
		t.Fatal("same head with changing target must discard entire snapshot")
	}
}

func TestSnapshotTargetRefreshAndWebhookRace(t *testing.T) {
	pool := testDBPool(t)
	q := db.New(pool)
	ctx := context.Background()
	pr := seedPRAt(t, pool, q, 1, "r", 5, "sha1")
	t.Cleanup(func() {
		pool.Exec(ctx, `DELETE FROM github_pull_request_check_run WHERE pr_id=$1`, pr.ID)
		pool.Exec(ctx, `DELETE FROM github_pull_request WHERE id=$1`, pr.ID)
	})
	race := false
	calls := 0
	srv := snapshotServer(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/o/r/pulls/5":
			fmt.Fprint(w, `{"head":{"sha":"sha1"},"base":{"ref":"main"},"mergeable":true,"mergeable_state":"clean"}`)
		case "/repos/o/r/commits/sha1/check-runs":
			if race {
				if _, err := pool.Exec(ctx, `UPDATE github_pull_request SET base_ref='release',updated_at=clock_timestamp() WHERE id=$1`, pr.ID); err != nil {
					t.Error(err)
				}
			}
			fmt.Fprint(w, `{"total_count":1,"check_runs":[{"id":1,"head_sha":"sha1","name":"ci","status":"completed","conclusion":"success"}]}`)
		case "/repos/o/r/commits/sha1/status":
			fmt.Fprint(w, `{"total_count":0,"statuses":[]}`)
		default:
			w.WriteHeader(404)
		}
	})
	defer srv.Close()
	m := NewManager(newTestClient(t, srv.URL), q, pool, func(context.Context, pgtype.UUID) { calls++ })
	m.jitter = func() time.Duration { return 0 }
	addr := address{InstallationID: 1, Owner: "o", Repo: "r", Number: 5}
	m.process(ctx, addr)
	row, err := q.GetGitHubPullRequestByID(ctx, pr.ID)
	if err != nil {
		t.Fatal(err)
	}
	if row.BaseRef.String != "main" || row.SnapshotBaseRef != "main" || calls != 1 {
		t.Fatal("API did not repair unknown target")
	}
	before := row.SnapshotFetchedAt
	race = true
	m.process(ctx, addr)
	row, err = q.GetGitHubPullRequestByID(ctx, pr.ID)
	if err != nil {
		t.Fatal(err)
	}
	if row.BaseRef.String != "release" || calls != 1 || !row.SnapshotFetchedAt.Time.Equal(before.Time) {
		t.Fatal("old API response overwrote newer webhook target or published success")
	}
}
