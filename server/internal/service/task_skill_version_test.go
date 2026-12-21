package service

import (
	"encoding/json"
	"testing"
)

func TestSkillBundleVersionMetadataSurvivesWithoutChangingHash(t *testing.T) {
	var versioned AgentSkillData
	if err := json.Unmarshal([]byte(`{"id":"skill","name":"rules","content":"body","version_id":"version-1","version":1}`), &versioned); err != nil {
		t.Fatal(err)
	}
	bundles, refs := BuildAgentSkillBundles([]AgentSkillData{versioned})
	b, _ := json.Marshal(bundles[0])
	r, _ := json.Marshal(refs[0])
	var full, ref map[string]any
	json.Unmarshal(b, &full)
	json.Unmarshal(r, &ref)
	if full["version_id"] != "version-1" || ref["version_id"] != "version-1" || ref["version"] != float64(1) {
		t.Fatalf("lost selected version: full=%s ref=%s", b, r)
	}
	legacy, _ := BuildAgentSkillBundles([]AgentSkillData{{ID: "skill", Name: "rules", Content: "body"}})
	if legacy[0].Hash != bundles[0].Hash {
		t.Fatal("version metadata changed manifest hash")
	}
}
