package handler

import (
	"context"
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func versionEndpoint(t *testing.T, method string) http.HandlerFunc {
	t.Helper()
	switch method {
	case "publish":
		h, ok := any(testHandler).(interface {
			PublishSkillVersion(http.ResponseWriter, *http.Request)
		})
		if !ok {
			t.Fatal("Skill version publishing is not implemented")
		}
		return h.PublishSkillVersion
	case "list":
		h, ok := any(testHandler).(interface {
			ListSkillVersions(http.ResponseWriter, *http.Request)
		})
		if !ok {
			t.Fatal("Skill version history is not implemented")
		}
		return h.ListSkillVersions
	case "pointer":
		h, ok := any(testHandler).(interface {
			SetPublishedSkillVersion(http.ResponseWriter, *http.Request)
		})
		if !ok {
			t.Fatal("Skill version rollback is not implemented")
		}
		return h.SetPublishedSkillVersion
	case "pin":
		h, ok := any(testHandler).(interface {
			SetAgentSkillVersion(http.ResponseWriter, *http.Request)
		})
		if !ok {
			t.Fatal("Agent skill pinning is not implemented")
		}
		return h.SetAgentSkillVersion
	}
	t.Fatal("unknown endpoint")
	return nil
}

func publishVersionForTest(t *testing.T, id string, requestID string, expected string, status int) map[string]any {
	t.Helper()
	req := newRequest(http.MethodPost, "/api/skills/"+id+"/versions", map[string]any{"request_id": requestID, "expected_updated_at": expected})
	req = withURLParams(req, "id", id)
	var out map[string]any
	testutil.Call(t, versionEndpoint(t, "publish"), req).Want(status).JSON(&out)
	return out
}

func TestSkillVersions_ImmutableCompleteAndIdempotent(t *testing.T) {
	if testHandler == nil {
		t.Skip("database unavailable")
	}
	ctx := context.Background()
	skill, err := testHandler.Queries.CreateSkill(ctx, db.CreateSkillParams{WorkspaceID: parseUUID(testWorkspaceID), Name: "version-" + uuid.NewString(), Description: "original", Content: "draft v1", Config: []byte(`{"origin":{"source":"github","url":"example"},"extra":1}`), CreatedBy: parseUUID(testUserID)})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		dbfx.Exec(t, `DELETE FROM skill_version WHERE skill_id=$1`, uuidToString(skill.ID))
		dbfx.Exec(t, `DELETE FROM skill_file WHERE skill_id=$1`, uuidToString(skill.ID))
		dbfx.Exec(t, `DELETE FROM skill WHERE id=$1`, uuidToString(skill.ID))
	})
	_, err = testHandler.Queries.UpsertSkillFile(ctx, db.UpsertSkillFileParams{SkillID: skill.ID, Path: "scripts/run.sh", Content: "old file"})
	if err != nil {
		t.Fatal(err)
	}
	skill, err = testHandler.Queries.GetSkill(ctx, skill.ID)
	if err != nil {
		t.Fatal(err)
	}
	var detail SkillWithFilesResponse
	getReq := withURLParams(newRequest(http.MethodGet, "/skill", nil), "id", uuidToString(skill.ID))
	testutil.Call(t, testHandler.GetSkill, getReq).Want(http.StatusOK).JSON(&detail)
	requestID := uuid.NewString()
	expected := detail.UpdatedAt
	v1 := publishVersionForTest(t, uuidToString(skill.ID), requestID, expected, http.StatusCreated)
	if v1["version"] != float64(1) || v1["content"] != "draft v1" || len(v1["files"].([]any)) != 1 {
		t.Fatalf("incomplete snapshot: %+v", v1)
	}
	if replay := publishVersionForTest(t, uuidToString(skill.ID), requestID, expected, http.StatusCreated); replay["id"] != v1["id"] {
		t.Fatalf("request replay created another snapshot: %+v", replay)
	}
	publishVersionForTest(t, uuidToString(skill.ID), requestID, time.Now().Format(time.RFC3339Nano), http.StatusConflict)
	_, err = testHandler.Queries.UpdateSkill(ctx, db.UpdateSkillParams{ID: skill.ID, Content: pgtype.Text{String: "draft v2", Valid: true}})
	if err != nil {
		t.Fatal(err)
	}
	_, err = testHandler.Queries.UpsertSkillFile(ctx, db.UpsertSkillFileParams{SkillID: skill.ID, Path: "scripts/run.sh", Content: "new file"})
	if err != nil {
		t.Fatal(err)
	}
	skill, err = testHandler.Queries.GetSkill(ctx, skill.ID)
	if err != nil {
		t.Fatal(err)
	}
	v2 := publishVersionForTest(t, uuidToString(skill.ID), uuid.NewString(), skill.UpdatedAt.Time.Format(time.RFC3339Nano), http.StatusCreated)
	req := withURLParams(newRequest(http.MethodPost, "/pointer", map[string]any{"version_id": v1["id"]}), "id", uuidToString(skill.ID))
	testutil.Call(t, versionEndpoint(t, "pointer"), req).Want(http.StatusOK)
	req = withURLParams(newRequest(http.MethodGet, "/versions", nil), "id", uuidToString(skill.ID))
	var history map[string]any
	testutil.Call(t, versionEndpoint(t, "list"), req).Want(http.StatusOK).JSON(&history)
	versions := history["versions"].([]any)
	if len(versions) != 2 || history["published_version_id"] != v1["id"] {
		t.Fatalf("rollback changed history: %+v", history)
	}
	for _, raw := range versions {
		v := raw.(map[string]any)
		if v["id"] == v1["id"] && (v["content"] != "draft v1" || v["files"].([]any)[0].(map[string]any)["content"] != "old file") {
			t.Fatalf("v1 mutated: %+v", v)
		}
	}
	if v1["content_hash"] == v2["content_hash"] {
		t.Fatal("content hash did not change")
	}
	current, err := testHandler.Queries.GetSkill(ctx, skill.ID)
	if err != nil {
		t.Fatal(err)
	}
	if current.Content != "draft v2" {
		t.Fatal("rollback changed draft")
	}
	agentID := dbfx.Agent(t, "version-agent", testRuntimeID, testutil.Cols{"owner_id": testUserID})
	dbfx.InsertNoID(t, "agent_skill", testutil.Cols{"agent_id": agentID, "skill_id": uuidToString(skill.ID)}, "agent_id=$1 AND skill_id=$2", agentID, uuidToString(skill.ID))
	pinReq := withURLParams(newRequest(http.MethodPut, "/version", map[string]any{"version_id": v1["id"]}), "id", agentID, "skillId", uuidToString(skill.ID))
	testutil.Call(t, versionEndpoint(t, "pin"), pinReq).Want(http.StatusNoContent)
	setReq := withURLParams(newRequest(http.MethodPut, "/skills", map[string]any{"skill_ids": []string{uuidToString(skill.ID)}}), "id", agentID)
	testutil.Call(t, testHandler.SetAgentSkills, setReq).Want(http.StatusOK)
	var pinned *string
	dbfx.QueryRow(t, `SELECT pinned_version_id::text FROM agent_skill WHERE agent_id=$1 AND skill_id=$2`, agentID, uuidToString(skill.ID)).Scan(&pinned)
	if pinned == nil || *pinned != v1["id"] {
		t.Fatal("replacing agent bindings discarded existing pin")
	}
}
