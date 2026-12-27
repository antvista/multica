package handler

import (
	"context"
	"fmt"
	"net/http"
	"reflect"
	"testing"

	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

type recordingIssueDeletedNotifier struct {
	t      *testing.T
	events []protocol.IssueDeletedPayload
}

func (n *recordingIssueDeletedNotifier) NotifyTaskAvailable(string, string) {}

func (n *recordingIssueDeletedNotifier) NotifyIssueDeleted(workspaceID, issueID string) {
	n.t.Helper()
	var exists bool
	if err := testPool.QueryRow(context.Background(), `SELECT EXISTS (SELECT 1 FROM issue WHERE workspace_id = $1 AND id = $2)`, workspaceID, issueID).Scan(&exists); err != nil {
		n.t.Fatal(err)
	}
	if exists {
		n.t.Fatal("issue deletion notification preceded commit")
	}
	n.events = append(n.events, protocol.IssueDeletedPayload{WorkspaceID: workspaceID, IssueID: issueID})
}

func TestIssueDeletionNotifiesOnlyAfterCommit(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	for _, batch := range []bool{false, true} {
		for _, failCommit := range []bool{false, true} {
			t.Run(fmt.Sprintf("batch=%t/failCommit=%t", batch, failCommit), func(t *testing.T) {
				issueID := dbfx.Issue(t, "issue-deleted-notification")
				h := *testHandler
				notifier := &recordingIssueDeletedNotifier{t: t}
				h.TaskService = &service.TaskService{
					Queries: h.Queries, TxStarter: testPool,
					Hub: testHandler.TaskService.Hub, Bus: testHandler.TaskService.Bus,
					Wakeup: notifier,
				}
				if failCommit {
					h.TxStarter = rollbackOnCommitTxStarter{pool: testPool}
				}
				status := http.StatusNoContent
				if batch {
					status = http.StatusOK
				}
				if failCommit {
					status = http.StatusInternalServerError
				}
				if batch {
					req := newRequest(http.MethodPost, "/api/issues/batch-delete?workspace_id="+testWorkspaceID, map[string]any{"issue_ids": []string{issueID, issueID}})
					testutil.Call(t, h.BatchDeleteIssues, req).Want(status)
				} else {
					issue, err := h.Queries.GetIssue(context.Background(), parseUUID(issueID))
					if err != nil {
						t.Fatal(err)
					}
					identifier := h.getIssuePrefix(context.Background(), issue.WorkspaceID) + "-" + fmt.Sprint(issue.Number)
					req := newRequest(http.MethodDelete, "/api/issues/"+identifier, nil)
					req = withURLParam(req, "id", identifier)
					testutil.Call(t, h.DeleteIssue, req).Want(status)
				}
				if failCommit {
					if len(notifier.events) != 0 {
						t.Fatalf("failed deletion emitted %+v", notifier.events)
					}
				} else {
					want := []protocol.IssueDeletedPayload{{WorkspaceID: testWorkspaceID, IssueID: issueID}}
					if !reflect.DeepEqual(notifier.events, want) {
						t.Fatalf("events = %+v, want %+v", notifier.events, want)
					}
				}
			})
		}
	}
}

func TestNotifyDaemonIssueDeletedWithoutOptionalNotifier(t *testing.T) {
	issue := db.Issue{}
	(&Handler{}).notifyDaemonIssueDeleted(issue)
	(&Handler{TaskService: &service.TaskService{}}).notifyDaemonIssueDeleted(issue)
}
