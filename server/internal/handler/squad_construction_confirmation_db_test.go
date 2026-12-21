package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"strings"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

func requireConstructionDB(t *testing.T) {
	t.Helper()
	if os.Getenv("MULTICA_RUN_TEAM_CONSTRUCTION_TESTS") != "1" {
		t.Skip("requires explicit dedicated team construction test database opt-in")
	}
	if testPool == nil || testHandler == nil {
		t.Fatal("dedicated database fixture unavailable")
	}
}

func constructionDBRequest(t *testing.T) constructionConfirmationRequest {
	t.Helper()
	requireConstructionDB(t)
	request := constructionRequestFixture()
	request.ClientRequestID = t.Name()
	request.Scope.ID = testWorkspaceID
	request.Suggestion.WorkspaceID = testWorkspaceID
	request.Suggestion.Name = t.Name()
	request.Suggestion.Roles[0].Agent = constructionAgentChoice{Kind: "new_agent", Name: t.Name() + "-leader", Description: "Coordinate delivery", Instructions: "Plan work", RuntimeID: testRuntimeID, SkillIDs: []string{}}
	// Batch-created rows are not fixture inserts, so clean their exact workspace
	// ownership separately; never remove a pre-existing user's resources.
	dbfx.Cleanup(t, `DELETE FROM agent WHERE workspace_id=$1 AND name=$2`, testWorkspaceID, request.Suggestion.Roles[0].Agent.Name)
	dbfx.Cleanup(t, `DELETE FROM agent_skill WHERE agent_id IN (SELECT id FROM agent WHERE workspace_id=$1 AND name=$2)`, testWorkspaceID, request.Suggestion.Roles[0].Agent.Name)
	dbfx.Cleanup(t, `DELETE FROM squad WHERE workspace_id=$1 AND name=$2`, testWorkspaceID, request.Suggestion.Name)
	dbfx.Cleanup(t, `DELETE FROM squad_member WHERE squad_id IN (SELECT id FROM squad WHERE workspace_id=$1 AND name=$2)`, testWorkspaceID, request.Suggestion.Name)
	dbfx.Cleanup(t, `DELETE FROM squad_construction_receipt WHERE workspace_id=$1 AND client_request_id=$2`, testWorkspaceID, request.ClientRequestID)
	return request
}

func cleanupConstructionSquad(t *testing.T, result ConstructionConfirmationResponse) {
	t.Helper()
 dbfx.Cleanup(t, `DELETE FROM agent WHERE id=ANY($1::uuid[]) AND workspace_id=$2 AND name=$3`, result.AgentIDs,testWorkspaceID,t.Name()+"-leader")
 dbfx.Cleanup(t, `DELETE FROM agent_skill WHERE agent_id IN (SELECT id FROM agent WHERE id=ANY($1::uuid[]) AND workspace_id=$2 AND name=$3)`,result.AgentIDs,testWorkspaceID,t.Name()+"-leader")
	dbfx.Cleanup(t, `DELETE FROM squad WHERE id=$1 AND workspace_id=$2`, result.SquadID, testWorkspaceID)
	dbfx.Cleanup(t, `DELETE FROM squad_member WHERE squad_id=$1`, result.SquadID)
	dbfx.Cleanup(t, `DELETE FROM squad_construction_receipt WHERE squad_id=$1 AND workspace_id=$2`, result.SquadID, testWorkspaceID)
}

func constructionPOST(input constructionConfirmationRequest, actor string) *http.Request {
	req := newRequest("POST", "/api/squads/construction-confirmation", input)
	if actor != "" {
		req.Header.Set("X-User-ID", actor)
	}
	return req
}
func constructionGET(clientID, actor string) *http.Request {
	req := withURLParam(newRequest("GET", "/api/squads/construction-confirmation/"+clientID, nil), "clientRequestID", clientID)
	if actor != "" {
		req.Header.Set("X-User-ID", actor)
	}
	return req
}

func TestConstructionDBMixedReplayRecoveryAndTombstone(t *testing.T) {
	input := constructionDBRequest(t)
	reuse := dbfx.Agent(t, t.Name()+"-reuse", testRuntimeID)
	human := dbfx.User(t, "Human", t.Name()+"@example.test")
	dbfx.Member(t, testWorkspaceID, human, "member")
	original := input.Suggestion.Roles[0]
	worker := original
	worker.ID = "worker"
	worker.Agent = constructionAgentChoice{Kind: "existing_agent", AgentID: reuse}
	reviewer := original
	reviewer.ID = "human"
	reviewer.Agent = constructionAgentChoice{Kind: "member", MemberID: human}
	input.Suggestion.Roles = append(input.Suggestion.Roles, worker, reviewer)
	var first, replay, recovered ConstructionConfirmationResponse
	testutil.Call(t, testHandler.ConfirmSquadConstruction, constructionPOST(input, "")).Want(201).JSON(&first)
	cleanupConstructionSquad(t, first)
	if first.SquadID == "" || len(first.AgentIDs) != 2 || first.AgentIDs[1] != reuse {
		t.Fatalf("unexpected batch result: %+v", first)
	}
	if count := dbfx.Count(t, `SELECT count(*) FROM squad_member WHERE squad_id=$1`, first.SquadID); count != 3 {
		t.Fatalf("members=%d", count)
	}
	var instructions string
	dbfx.QueryRow(t, `SELECT instructions FROM squad WHERE id=$1`, first.SquadID).Scan(&instructions)
	if instructions == "" || !strings.Contains(instructions, reuse) || !strings.Contains(instructions, human) {
		t.Fatal("final role to member assignments were not saved")
	}
	testutil.Call(t, testHandler.ConfirmSquadConstruction, constructionPOST(input, "")).Want(200).JSON(&replay)
	testutil.Call(t, testHandler.GetSquadConstructionReceipt, constructionGET(input.ClientRequestID, "")).Want(200).JSON(&recovered)
	if !reflect.DeepEqual(first, replay) || !reflect.DeepEqual(first, recovered) {
		t.Fatalf("recovery changed result: %+v %+v %+v", first, replay, recovered)
	}
	changed := input
	changed.Suggestion.Objective = "Different final edit"
	testutil.Call(t, testHandler.ConfirmSquadConstruction, constructionPOST(changed, "")).Want(409)
	testutil.Call(t, testHandler.GetSquadConstructionReceipt, constructionGET(input.ClientRequestID, human)).Want(404)
	if n := dbfx.Count(t, `SELECT count(*) FROM agent_task_queue WHERE agent_id=ANY($1::uuid[])`, first.AgentIDs); n != 0 {
		t.Fatalf("construction started %d tasks", n)
	}
	dbfx.Exec(t, `UPDATE squad SET archived_at=now() WHERE id=$1`, first.SquadID)
	testutil.Call(t, testHandler.GetSquadConstructionReceipt, constructionGET(input.ClientRequestID, "")).Want(404)
	testutil.Call(t, testHandler.ConfirmSquadConstruction, constructionPOST(input, "")).Want(404)
	if n := dbfx.Count(t, `SELECT count(*) FROM squad_construction_receipt WHERE workspace_id=$1 AND actor_id=$2 AND client_request_id=$3`, testWorkspaceID, testUserID, input.ClientRequestID); n != 1 {
		t.Fatalf("receipt count=%d", n)
	}
}

func TestConstructionDBCandidatesMatchConfirmationPermissions(t *testing.T) {
	requireConstructionDB(t)
	human := dbfx.User(t, "Private Owner", t.Name()+"@example.test")
	dbfx.Member(t, testWorkspaceID, human, "member")
	candidate := dbfx.Agent(t, t.Name(), testRuntimeID, testutil.Cols{"owner_id": human, "visibility": "private", "permission_mode": "private"})
	var options squadConstructionOptions
	testutil.Call(t, testHandler.GetSquadConstructionOptions, newRequest("GET", "/api/squads/construction-options", nil)).Want(200).JSON(&options)
	for _, entry := range options.Agents {
		if entry.ID == candidate {
			t.Fatal("suggested a candidate that confirmation will always reject")
		}
	}
}

func TestConstructionDBRollsBackPartialAgentWrites(t *testing.T) {
	input := constructionDBRequest(t)
	role := input.Suggestion.Roles[0]
	role.ID = "missing-human"
	role.Agent = constructionAgentChoice{Kind: "member", MemberID: constructionTestAgent}
	input.Suggestion.Roles = append(input.Suggestion.Roles, role)
	testutil.Call(t, testHandler.ConfirmSquadConstruction, constructionPOST(input, "")).Want(400)
	for table, where := range map[string]string{"agent": "name", "squad": "name", "squad_construction_receipt": "client_request_id"} {
		value := input.Suggestion.Name
		if table == "agent" {
			value = input.Suggestion.Roles[0].Agent.Name
		}
		if table == "squad_construction_receipt" {
			value = input.ClientRequestID
		}
		if n := dbfx.Count(t, fmt.Sprintf(`SELECT count(*) FROM %s WHERE workspace_id=$1 AND %s=$2`, table, where), testWorkspaceID, value); n != 0 {
			t.Fatalf("partial %s rows=%d", table, n)
		}
	}
}

func TestConstructionDBDuplicateAgentNameRollsBack(t *testing.T) {
	input := constructionDBRequest(t)
	existingName := t.Name() + "-existing"
	dbfx.Agent(t, existingName, testRuntimeID)
	role := input.Suggestion.Roles[0]
	role.ID = "worker"
	role.Agent.Name = existingName
	input.Suggestion.Roles = append(input.Suggestion.Roles, role)
	testutil.Call(t, testHandler.ConfirmSquadConstruction, constructionPOST(input, "")).Want(409)
	if n := dbfx.Count(t, `SELECT count(*) FROM agent WHERE workspace_id=$1 AND name=$2`, testWorkspaceID, input.Suggestion.Roles[0].Agent.Name); n != 0 {
		t.Fatalf("first new agent survived rollback: %d", n)
	}
}

func TestConstructionDBConcurrentRequestCreatesOneBatch(t *testing.T) {
	input := constructionDBRequest(t)
	const calls = 4
	results := make(chan *httptest.ResponseRecorder, calls)
	var wait sync.WaitGroup
	for i := 0; i < calls; i++ {
		wait.Add(1)
		go func() {
			defer wait.Done()
			rec := httptest.NewRecorder()
			testHandler.ConfirmSquadConstruction(rec, constructionPOST(input, ""))
			results <- rec
		}()
	}
	wait.Wait()
	close(results)
	created := 0
	var squad string
	for rec := range results {
		if rec.Code == 201 {
			created++
		} else if rec.Code != 200 {
			t.Fatalf("concurrent status %d: %s", rec.Code, rec.Body.String())
		}
		var result ConstructionConfirmationResponse
		if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil {
			t.Fatal(err)
		}
		if squad != "" && result.SquadID != squad {
			t.Fatal("duplicate batches")
		}
		squad = result.SquadID
	}
	cleanupConstructionSquad(t, ConstructionConfirmationResponse{SquadID: squad})
	if created != 1 {
		t.Fatalf("created responses=%d", created)
	}
	if n := dbfx.Count(t, `SELECT count(*) FROM agent WHERE workspace_id=$1 AND name=$2`, testWorkspaceID, input.Suggestion.Roles[0].Agent.Name); n != 1 {
		t.Fatalf("new agents=%d", n)
	}
}

type constructionBeginHook func(context.Context) (pgx.Tx, error)

func (hook constructionBeginHook) Begin(ctx context.Context) (pgx.Tx, error) { return hook(ctx) }

func TestConstructionDBScopeAndRevokedPermission(t *testing.T) {
	input := constructionDBRequest(t)
	lead := dbfx.User(t, "Project lead", t.Name()+"@example.test")
	dbfx.Member(t, testWorkspaceID, lead, "member")
	rt := dbfx.Runtime(t, t.Name()+"-runtime", testutil.Cols{"owner_id": lead})
	input.Suggestion.Roles[0].Agent.RuntimeID = rt
	project := dbfx.Project(t, t.Name(), testutil.Cols{"lead_type": "member", "lead_id": lead})
	input.Scope = constructionScope{Kind: "project", ID: project}
	var result ConstructionConfirmationResponse
	testutil.Call(t, testHandler.ConfirmSquadConstruction, constructionPOST(input, lead)).Want(201).JSON(&result)
	cleanupConstructionSquad(t, result)
	// Current scope ownership is checked again even for a durable replay.
	dbfx.Exec(t, `UPDATE project SET lead_id=$1 WHERE id=$2`, testUserID, project)
	testutil.Call(t, testHandler.GetSquadConstructionReceipt, constructionGET(input.ClientRequestID, lead)).Want(403)
	input.ClientRequestID += "-revoked"
	input.Scope = constructionScope{Kind: "workspace", ID: testWorkspaceID}
	testutil.Call(t, testHandler.ConfirmSquadConstruction, constructionPOST(input, lead)).Want(403)
}

func TestConstructionDBScopeCreatorAndPrivateCandidates(t *testing.T) {
	input := constructionDBRequest(t)
	creator := dbfx.User(t, "Creator", t.Name()+"@example.test")
	dbfx.Member(t, testWorkspaceID, creator, "member")
	rt := dbfx.Runtime(t, t.Name()+"-runtime", testutil.Cols{"owner_id": creator})
	private := dbfx.Agent(t, t.Name()+"-private", testRuntimeID)
	own := dbfx.Agent(t, t.Name()+"-own", rt, testutil.Cols{"owner_id": creator})
	scope := dbfx.Squad(t, t.Name()+"-scope", own, testutil.Cols{"creator_id": creator})
	input.Scope = constructionScope{Kind: "squad", ID: scope}
	input.Suggestion.Roles[0].Agent = constructionAgentChoice{Kind: "existing_agent", AgentID: own}
	var result ConstructionConfirmationResponse
	testutil.Call(t, testHandler.ConfirmSquadConstruction, constructionPOST(input, creator)).Want(201).JSON(&result)
	cleanupConstructionSquad(t, result)
	input.ClientRequestID += "-private"
	input.Suggestion.Roles[0].Agent = constructionAgentChoice{Kind: "existing_agent", AgentID: private}
	testutil.Call(t, testHandler.ConfirmSquadConstruction, constructionPOST(input, creator)).Want(403)
	// Admin is not a runtime-owner or private-agent invocation bypass either.
	otherRT := dbfx.Runtime(t, t.Name()+"-private-runtime", testutil.Cols{"owner_id": creator})
	input.Scope = constructionScope{Kind: "workspace", ID: testWorkspaceID}
	input.Suggestion.Roles[0].Agent = constructionAgentChoice{Kind: "new_agent", Name: t.Name() + "-admin", Description: "Work", Instructions: "Work", RuntimeID: otherRT}
	testutil.Call(t, testHandler.ConfirmSquadConstruction, constructionPOST(input, "")).Want(403)
}

func TestConstructionDBRevalidatesMembershipInsideTransaction(t *testing.T) {
	input := constructionDBRequest(t)
	h := *testHandler
	h.TxStarter = constructionBeginHook(func(ctx context.Context) (pgx.Tx, error) {
		if _, err := testPool.Exec(ctx, `UPDATE member SET role='member' WHERE workspace_id=$1 AND user_id=$2`, testWorkspaceID, testUserID); err != nil {
			return nil, err
		}
		return testPool.Begin(ctx)
	})
	dbfx.Cleanup(t, `UPDATE member SET role='owner' WHERE workspace_id=$1 AND user_id=$2`, testWorkspaceID, testUserID)
	testutil.Call(t, h.ConfirmSquadConstruction, constructionPOST(input, "")).Want(403)
}

func TestConstructionDBPublishesOnlyAfterCommit(t *testing.T) {
	input := constructionDBRequest(t)
	h := *testHandler
	h.Bus = events.New()
	published := 0
	h.Bus.SubscribeAll(func(event events.Event) {
		if event.Type != protocol.EventAgentCreated && event.Type != protocol.EventSquadCreated {
			t.Errorf("unexpected event %s", event.Type)
			return
		}
		published++
		if n := dbfx.Count(t, `SELECT count(*) FROM squad_construction_receipt WHERE workspace_id=$1 AND client_request_id=$2`, testWorkspaceID, input.ClientRequestID); n != 1 {
			t.Errorf("published before receipt commit: %d", n)
		}
	})
	var result ConstructionConfirmationResponse
	testutil.Call(t, h.ConfirmSquadConstruction, constructionPOST(input, "")).Want(201).JSON(&result)
	cleanupConstructionSquad(t, result)
	if published != 2 {
		t.Fatalf("events=%d", published)
	}
	testutil.Call(t, h.ConfirmSquadConstruction, constructionPOST(input, "")).Want(200)
	if published != 2 {
		t.Fatalf("replay published duplicate events=%d", published)
	}
	failed := input
	failed.ClientRequestID += "-fail"
	failed.Suggestion.Name += "-fail"
	role := failed.Suggestion.Roles[0]
	role.ID = "missing"
	role.Agent = constructionAgentChoice{Kind: "member", MemberID: constructionTestAgent}
	failed.Suggestion.Roles = append(failed.Suggestion.Roles, role)
	testutil.Call(t, h.ConfirmSquadConstruction, constructionPOST(failed, "")).Want(409)
	if published != 2 {
		t.Fatalf("rollback published events=%d", published)
	}
}
