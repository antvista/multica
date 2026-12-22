package handler

import (
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestAgentBuilderDraftOutputPolicy(t *testing.T) {
	if strings.Contains(agentBuilderInstructions, "Every response MUST") {
		t.Fatal("unchanged conversations still require a full draft")
	}
	for _, rule := range []string{"Only when", "greetings", "unchanged", "exactly one", "complete", "Never request"} {
		if !strings.Contains(agentBuilderInstructions, rule) {
			t.Fatalf("missing builder policy: %s", rule)
		}
	}
}

func TestAgentBuilderClaimUsesCurrentPolicy(t *testing.T) {
	old := db.Agent{Kind: "system", SystemKey: pgtype.Text{String: agentBuilderSystemKeyPrefix + "existing", Valid: true}, Instructions: "Every response MUST end with a draft"}
	if got := agentBuilderInstructionsForClaim(old); got != agentBuilderInstructions {
		t.Fatal("old carrier retains obsolete output policy")
	}
	if old.Instructions != "Every response MUST end with a draft" {
		t.Fatal("claim policy must not write the carrier")
	}
	for _, agent := range []db.Agent{
		{Kind: "user", SystemKey: old.SystemKey, Instructions: "user instructions"},
		{Kind: "system", SystemKey: pgtype.Text{String: "mika", Valid: true}, Instructions: "Mika instructions"},
		{Kind: "system", SystemKey: pgtype.Text{String: old.SystemKey.String}, Instructions: "unidentified instructions"},
	} {
		if got := agentBuilderInstructionsForClaim(agent); got != agent.Instructions {
			t.Fatal("rewrote a non-builder agent")
		}
	}
}
