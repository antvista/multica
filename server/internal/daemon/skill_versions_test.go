package daemon

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestFrozenSkillVersionRejectsChangedDownload(t *testing.T) {
	old := makeResolvableSkillBundleWith("skill-one", "published", "one")
	ref := skillRefFromBundle(old)
	changed := makeResolvableSkillBundleWith("skill-one", "draft", "two")
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		json.NewEncoder(w).Encode(map[string]any{"bundles": []SkillData{changed}})
	}))
	defer server.Close()
	d := &Daemon{client: NewClient(server.URL), skillCache: NewSkillBundleCache(t.TempDir())}
	task := &Task{ID: "task-one", RuntimeID: "runtime-one", WorkspaceID: "workspace-one", SkillSelectionFrozen: true, Agent: &AgentData{SkillRefs: []SkillRefData{ref}}}
	if err := d.ensureTaskSkillBundles(context.Background(), task); err == nil {
		t.Fatal("frozen task accepted changed skill")
	}
}

func TestFrozenSkillVersionUsesClaimMetadataOnCacheHit(t *testing.T) {
	cached := makeResolvableSkillBundle("skill-one")
	cached.VersionID = "published-one"
	cached.Version = 1
	ref := skillRefFromBundle(cached)
	ref.VersionID = "published-two"
	ref.Version = 2
	d := &Daemon{skillCache: NewSkillBundleCache(t.TempDir())}
	if err := d.skillCache.Store("workspace-one", cached); err != nil {
		t.Fatal(err)
	}
	task := &Task{WorkspaceID: "workspace-one", SkillSelectionFrozen: true, Agent: &AgentData{SkillRefs: []SkillRefData{ref}}}
	if err := d.ensureTaskSkillBundles(context.Background(), task); err != nil {
		t.Fatal(err)
	}
	loaded := task.Agent.Skills[0]
	if loaded.VersionID != ref.VersionID || loaded.Version != 2 || loaded.Hash != ref.Hash {
		t.Fatalf("cache changed selected version: %+v", loaded)
	}
}

func TestSkillPreparationReportsExactClaimWithoutContent(t *testing.T) {
	called := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		called++
		if r.URL.Path != "/api/daemon/runtimes/runtime-one/tasks/task-one/skill-bundles/prepared" {
			t.Errorf("unexpected path %s", r.URL.Path)
		}
		var body map[string]json.RawMessage
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Fatal(err)
		}
		var attempt int
		json.Unmarshal(body["attempt"], &attempt)
		if attempt != 3 {
			t.Errorf("wrong attempt %d", attempt)
		}
		var timestamp string
		json.Unmarshal(body["dispatched_at"], &timestamp)
		if timestamp != "2026-11-27T00:00:00Z" {
			t.Error("missing claim timestamp")
		}
		var skills []map[string]json.RawMessage
		json.Unmarshal(body["skills"], &skills)
		if len(skills) != 1 {
			t.Errorf("expected exact selection, got %d", len(skills))
		} else {
			if _, ok := skills[0]["content"]; ok {
				t.Error("report disclosed full content")
			}
			var id string
			json.Unmarshal(skills[0]["version_id"], &id)
			if id != "published-one" {
				t.Error("wrong version")
			}
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	defer server.Close()
	skill := makeResolvableSkillBundle("skill-one")
	skill.VersionID = "published-one"
	skill.Version = 1
	task := Task{ID: "task-one", RuntimeID: "runtime-one", Attempt: 3, DispatchedAt: "2026-11-27T00:00:00Z", SkillVersionsSupported: true, SkillSelectionFrozen: true, Agent: &AgentData{Skills: []SkillData{skill}, SkillRefs: []SkillRefData{skillRefFromBundle(skill)}}}
	d := &Daemon{client: NewClient(server.URL)}
	if err := d.reportPreparedSkillVersions(context.Background(), task); err != nil {
		t.Fatal(err)
	}
	if called != 1 {
		t.Errorf("expected one report, got %d", called)
	}
	task.SkillVersionsSupported = false
	if err := d.reportPreparedSkillVersions(context.Background(), task); err != nil {
		t.Fatal(err)
	}
	if called != 1 {
		t.Error("legacy server received unsupported report")
	}
}

func TestSkillPreparationRejectsMissingOrChangedSelectionBeforeHTTP(t *testing.T) {
	ref := skillRefFromBundle(makeResolvableSkillBundle("skill-one"))
	task := Task{ID: "task-one", RuntimeID: "runtime-one", Attempt: 1, DispatchedAt: "2026-11-27T00:00:00Z", SkillVersionsSupported: true, SkillSelectionFrozen: true, Agent: &AgentData{SkillRefs: []SkillRefData{ref}}}
	d := &Daemon{}
	if err := d.reportPreparedSkillVersions(context.Background(), task); err == nil {
		t.Fatal("missing skill was confirmed")
	}
	task.Agent.Skills = []SkillData{makeResolvableSkillBundleWith("skill-one", "changed", "changed")}
	if err := d.reportPreparedSkillVersions(context.Background(), task); err == nil {
		t.Fatal("changed skill was confirmed")
	}
}

func TestSkillPreparationStaleClaimUsesDiscardPath(t *testing.T) {
	for _, code := range []string{"skill_preparation_stale_claim", "skill_preparation_mismatch"} {
		t.Run(code, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(http.StatusConflict)
				json.NewEncoder(w).Encode(map[string]string{"code": code})
			}))
			defer server.Close()
			skill := makeResolvableSkillBundle("skill-one")
			ref := skillRefFromBundle(skill)
			task := Task{ID: "task-one", RuntimeID: "runtime-one", Attempt: 1, DispatchedAt: "2026-11-27T00:00:00Z", SkillVersionsSupported: true, SkillSelectionFrozen: true, Agent: &AgentData{Skills: []SkillData{skill}, SkillRefs: []SkillRefData{ref}}}
			d := &Daemon{client: NewClient(server.URL)}
			err := d.reportPreparedSkillVersions(context.Background(), task)
			if err == nil {
				t.Fatal("rejected report returned success")
			}
			if errors.Is(err, errStartClaimRejected) != (code == "skill_preparation_stale_claim") {
				t.Fatalf("wrong discard classification: %v", err)
			}
		})
	}
}

func TestSkillPreparationPropagatesRejectedReport(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { http.Error(w, "stale claim", http.StatusConflict) }))
	defer server.Close()
	skill := makeResolvableSkillBundle("skill-one")
	ref := skillRefFromBundle(skill)
	task := Task{ID: "task-one", RuntimeID: "runtime-one", Attempt: 1, DispatchedAt: "2026-11-27T00:00:00Z", SkillVersionsSupported: true, SkillSelectionFrozen: true, Agent: &AgentData{Skills: []SkillData{skill}, SkillRefs: []SkillRefData{ref}}}
	d := &Daemon{client: NewClient(server.URL)}
	if err := d.reportPreparedSkillVersions(context.Background(), task); err == nil {
		t.Fatal("rejected preparation report allowed launch")
	}
}
