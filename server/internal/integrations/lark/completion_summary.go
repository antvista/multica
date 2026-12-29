package lark

import (
	"context"
	"errors"

	"github.com/multica-ai/multica/server/internal/tasksummary"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// SendCompletionSummary reuses the interactive Markdown card client without editing an existing reply.
func SendCompletionSummary(ctx context.Context, client APIClient, resolver CredentialsResolver, row db.ChannelInstallation, target tasksummary.Target, summary tasksummary.Summary) (string, error) {
	if client == nil || !client.IsConfigured() || resolver == nil {
		return "", errors.New("feishu: summary transport unavailable")
	}
	inst, err := installationFromRow(row)
	if err != nil {
		return "", errors.New("feishu: summary installation invalid")
	}
	secret, err := resolver.DecryptAppSecret(inst)
	if err != nil || secret == "" || inst.AppID == "" {
		return "", errors.New("feishu: summary credentials invalid")
	}
	creds := InstallationCredentials{AppID: inst.AppID, AppSecret: secret, Region: RegionOrDefault(inst.Region)}
	if inst.TenantKey.Valid {
		creds.TenantKey = inst.TenantKey.String
	}
	id, err := client.SendMarkdownCard(ctx, SendMarkdownCardParams{InstallationID: creds, ChatID: ChatID(target.ChatID), Markdown: "# " + summary.Title + "\n\n" + summary.Markdown, Summary: summary.Title})
	if err != nil {
		return "", errors.New("feishu: summary send failed")
	}
	if id == "" {
		return "", errors.New("feishu: summary acknowledgement missing")
	}
	return id, nil
}
