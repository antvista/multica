package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func hasVersionedSkills(skills []db.Skill) bool {
	for _, skill := range skills {
		if skill.VersioningEnabled {
			return true
		}
	}
	return false
}

func (s *TaskService) applyPublishedSkillSelections(ctx context.Context, agentID pgtype.UUID, skills []AgentSkillData) ([]AgentSkillData, error) {
	selections, err := s.Queries.ListAgentSkillVersionSelections(ctx, agentID)
	if err != nil {
		return nil, fmt.Errorf("load published skill selections: %w", err)
	}
	selected := make(map[string]AgentSkillData, len(selections))
	for _, selection := range selections {
		if !selection.VersionID.Valid || !selection.Version.Valid || len(selection.Snapshot) == 0 {
			return nil, errors.New("versioned skill has no valid published selection")
		}
		var snapshot struct {
			Name        string               `json:"name"`
			Description string               `json:"description"`
			Content     string               `json:"content"`
			Files       []AgentSkillFileData `json:"files"`
		}
		if err := json.Unmarshal(selection.Snapshot, &snapshot); err != nil {
			return nil, fmt.Errorf("decode published skill: %w", err)
		}
		id := util.UUIDToString(selection.ID)
		selected[id] = AgentSkillData{ID: id, Name: snapshot.Name, Description: snapshot.Description, Content: snapshot.Content, Files: snapshot.Files, VersionID: util.UUIDToString(selection.VersionID), Version: selection.Version.Int32}
	}
	for i := range skills {
		if version, ok := selected[skills[i].ID]; ok {
			skills[i] = version
		}
	}
	return skills, nil
}

func (s *TaskService) freezeTaskSkillSelection(ctx context.Context, q *db.Queries, task db.AgentTaskQueue, agent db.Agent) error {
	if _, err := q.GetTaskSkillSelection(ctx, task.ID); err == nil {
		return nil
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return fmt.Errorf("read frozen task skills: %w", err)
	}
	if task.RetryOfTaskID.Valid {
		parent, err := q.GetTaskSkillSelection(ctx, task.RetryOfTaskID)
		if err == nil {
			return q.CreateTaskSkillSelection(ctx, db.CreateTaskSkillSelectionParams{TaskID: task.ID, WorkspaceID: parent.WorkspaceID, Bundles: parent.Bundles})
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
	}
	skills, err := q.LockAgentSkillsForSelection(ctx, agent.ID)
	if err != nil {
		return fmt.Errorf("lock selected skills: %w", err)
	}
	if !hasVersionedSkills(skills) {
		return nil
	}
	scoped := &TaskService{Queries: q}
	loaded, err := scoped.skillsWithFiles(ctx, skills)
	if err != nil {
		return err
	}
	loaded, err = scoped.applyPublishedSkillSelections(ctx, agent.ID, loaded)
	if err != nil {
		return err
	}
	loaded = append(loaded, s.BuiltinSkills(agent.SystemKey.String, false)...)
	bundles, _ := BuildAgentSkillBundles(loaded)
	encoded, err := json.Marshal(bundles)
	if err != nil {
		return err
	}
	return q.CreateTaskSkillSelection(ctx, db.CreateTaskSkillSelectionParams{TaskID: task.ID, WorkspaceID: agent.WorkspaceID, Bundles: encoded})
}

// FrozenTaskSkillBundles reads the original task selection, without current binding checks.
func (s *TaskService) FrozenTaskSkillBundles(ctx context.Context, taskID pgtype.UUID) ([]AgentSkillData, bool, error) {
	selection, err := s.Queries.GetTaskSkillSelection(ctx, taskID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	var bundles []AgentSkillData
	if err := json.Unmarshal(selection.Bundles, &bundles); err != nil {
		return nil, true, fmt.Errorf("decode frozen skills: %w", err)
	}
	return bundles, true, nil
}

// LoadTaskSkillBundles returns frozen bundles when selected, or the legacy dynamic set.
func (s *TaskService) LoadTaskSkillBundles(ctx context.Context, task db.AgentTaskQueue, agent db.Agent, legacyRedirects bool) ([]AgentSkillData, []AgentSkillRefData, bool, error) {
	bundles, frozen, err := s.FrozenTaskSkillBundles(ctx, task.ID)
	if err != nil {
		return nil, nil, frozen, err
	}
	if frozen {
		_, refs := BuildAgentSkillBundles(bundles)
		return bundles, refs, true, nil
	}
	bundles, refs, err := s.LoadAgentSkillBundles(ctx, task.AgentID, agent.SystemKey.String, legacyRedirects)
	return bundles, refs, false, err
}

// SkillPreparationRef is a daemon's exact installed bundle identity.
type SkillPreparationRef struct {
	ID        string `json:"id"`
	Source    string `json:"source"`
	VersionID string `json:"version_id,omitempty"`
	Hash      string `json:"hash"`
}

// CanonicalSkillPreparation validates and canonicalizes a complete preparation report.
func CanonicalSkillPreparation(bundles []AgentSkillData, report []SkillPreparationRef) ([]byte, error) {
	if len(bundles) != len(report) {
		return nil, errors.New("skill preparation must report the complete selected set")
	}
	expected := make(map[string]AgentSkillData, len(bundles))
	for _, bundle := range bundles {
		expected[AgentSkillBundleKey(bundle.Source, bundle.ID)] = bundle
	}
	seen := make(map[string]bool, len(report))
	canonical := append([]SkillPreparationRef{}, report...)
	for _, ref := range canonical {
		key := AgentSkillBundleKey(ref.Source, ref.ID)
		bundle, ok := expected[key]
		if !ok || seen[key] || bundle.Hash != ref.Hash || bundle.VersionID != ref.VersionID {
			return nil, errors.New("skill preparation does not match selected bundles")
		}
		seen[key] = true
	}
	sort.Slice(canonical, func(i, j int) bool {
		return AgentSkillBundleKey(canonical[i].Source, canonical[i].ID) < AgentSkillBundleKey(canonical[j].Source, canonical[j].ID)
	})
	return json.Marshal(canonical)
}
