package daemon

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"time"
)

type PreparedSkillVersion struct {
	ID        string `json:"id"`
	Source    string `json:"source"`
	VersionID string `json:"version_id,omitempty"`
	Hash      string `json:"hash"`
}

type PreparedSkillVersionsRequest struct {
	Attempt      int                    `json:"attempt"`
	DispatchedAt string                 `json:"dispatched_at"`
	Skills       []PreparedSkillVersion `json:"skills"`
}

func (d *Daemon) reportPreparedSkillVersions(ctx context.Context, task Task) error {
	if !task.SkillVersionsSupported || !task.SkillSelectionFrozen {
		return nil
	}
	if task.Agent == nil || task.Attempt < 1 || task.ID == "" || task.RuntimeID == "" {
		return fmt.Errorf("skill preparation missing claim identity")
	}
	if _, err := time.Parse(time.RFC3339Nano, task.DispatchedAt); err != nil {
		return fmt.Errorf("skill preparation invalid claim timestamp")
	}
	if len(task.Agent.Skills) != len(task.Agent.SkillRefs) {
		return fmt.Errorf("skill preparation did not load the exact frozen selection")
	}
	report := PreparedSkillVersionsRequest{Attempt: task.Attempt, DispatchedAt: task.DispatchedAt, Skills: make([]PreparedSkillVersion, 0, len(task.Agent.Skills))}
	selected := make(map[string]SkillRefData, len(task.Agent.SkillRefs))
	for _, ref := range task.Agent.SkillRefs {
		key := skillRefKey(ref.Source, ref.ID)
		if _, duplicate := selected[key]; duplicate {
			return fmt.Errorf("skill preparation duplicate selected skill")
		}
		selected[key] = ref
	}
	for _, bundle := range task.Agent.Skills {
		key := skillRefKey(bundle.Source, bundle.ID)
		ref, ok := selected[key]
		if !ok || bundle.VersionID != ref.VersionID || !validateSkillBundle(ref, bundle) {
			return fmt.Errorf("skill preparation does not match frozen skill %s", bundle.ID)
		}
		delete(selected, key)
		report.Skills = append(report.Skills, PreparedSkillVersion{ID: bundle.ID, Source: bundle.Source, VersionID: bundle.VersionID, Hash: bundle.Hash})
	}
	err := d.client.postJSON(ctx, fmt.Sprintf("/api/daemon/runtimes/%s/tasks/%s/skill-bundles/prepared", task.RuntimeID, task.ID), report, nil)
	var response *requestError
	if errors.As(err, &response) && response.StatusCode == http.StatusConflict {
		var body struct {
			Code string `json:"code"`
		}
		if json.Unmarshal([]byte(response.Body), &body) == nil && body.Code == "skill_preparation_stale_claim" {
			return fmt.Errorf("%w: %w", errStartClaimRejected, err)
		}
	}
	return err
}
