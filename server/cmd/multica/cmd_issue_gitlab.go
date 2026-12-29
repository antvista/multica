package main

import (
	"context"
	"fmt"
	"net/url"
	"os"
	"regexp"
	"strings"

	"github.com/spf13/cobra"

	"github.com/multica-ai/multica/server/internal/cli"
)

var gitLabHeadSHA = regexp.MustCompile(`^[a-fA-F0-9]{40}([a-fA-F0-9]{24})?$`)

func init() {
	issueCmd.AddCommand(newIssueGitLabCmd())
}

func newIssueGitLabCmd() *cobra.Command {
	group := &cobra.Command{
		Use:   "gitlab",
		Short: "Read and merge GitLab merge requests through a workspace connection",
		Long:  "GitLab credentials stay on the Multica server. Workspace administrators can grant persistent merge access when creating or editing an agent, scoped to a GitLab connection, project, target branches and options. Within that scope, agents merge without per-request authorization. Otherwise, administrators can authorize one specific MR and SHA. Every merge still checks the current source SHA and GitLab rules.",
	}
	commands := []struct {
		name, use, short string
		args             int
	}{
		{"link", "link <issue-id> --url <merge-request-url>", "Fetch and link a GitLab merge request without waiting for a webhook", 1},
		{"get", "get <issue-id> <pull-request-id>", "Read fresh GitLab merge request and authorization status", 2},
		{"merge", "merge <issue-id> <pull-request-id> --sha <source-sha> --yes", "Merge the exact authorized source commit without bypassing GitLab rules", 2},
		{"authorize", "authorize <issue-id> <pull-request-id> --sha <source-sha> --agent-id <agent-id> --yes", "Authorize one agent to merge this request and source SHA (administrators only)", 2},
		{"revoke", "revoke <issue-id> <pull-request-id> --yes", "Revoke the merge authorization (administrators only)", 2},
	}
	for _, spec := range commands {
		cmd := &cobra.Command{Use: spec.use, Short: spec.short, Args: exactArgs(spec.args), RunE: runIssueGitLab}
		cmd.Flags().String("output", "json", "Output format: json or table")
		switch spec.name {
		case "link":
			cmd.Flags().String("url", "", "GitLab merge request URL on a configured instance")
		case "merge", "authorize":
			cmd.Flags().String("sha", "", "Exact source HEAD SHA read from the merge request")
			cmd.Flags().Bool("squash", false, "Squash commits when merging (must match the agent authorization)")
			cmd.Flags().Bool("remove-source-branch", false, "Delete the source branch after merging (must match the agent authorization)")
			cmd.Flags().Bool("yes", false, "Confirm this specific merge or authorization")
			if spec.name == "authorize" {
				cmd.Flags().String("agent-id", "", "Full UUID of the agent authorized to merge")
			}
		case "revoke":
			cmd.Flags().Bool("yes", false, "Confirm revoking this merge authorization")
		default:
		}
		group.AddCommand(cmd)
	}
	return group
}

func runIssueGitLab(cmd *cobra.Command, args []string) error {
	output, _ := cmd.Flags().GetString("output")
	if output != "json" && output != "table" {
		return fmt.Errorf("--output must be json or table")
	}
	var body map[string]any
	switch cmd.Name() {
	case "link":
		raw, _ := cmd.Flags().GetString("url")
		raw = strings.TrimSpace(raw)
		u, err := url.Parse(raw)
		if err != nil || u.Host == "" || u.User != nil || (u.Scheme != "http" && u.Scheme != "https") {
			return fmt.Errorf("--url must be an absolute GitLab merge request URL without credentials")
		}
		body = map[string]any{"url": raw}
	case "merge", "authorize":
		sha, _ := cmd.Flags().GetString("sha")
		sha = strings.TrimSpace(sha)
		if !gitLabHeadSHA.MatchString(sha) {
			return fmt.Errorf("--sha must be the full source HEAD SHA from `multica issue gitlab get`")
		}
		squash, _ := cmd.Flags().GetBool("squash")
		removeSource, _ := cmd.Flags().GetBool("remove-source-branch")
		body = map[string]any{"sha": strings.ToLower(sha), "squash": squash, "remove_source_branch": removeSource}
		if cmd.Name() == "authorize" {
			agentID, _ := cmd.Flags().GetString("agent-id")
			if !uuidRegexp.MatchString(agentID) {
				return fmt.Errorf("--agent-id must be a full agent UUID")
			}
			body["agent_id"] = strings.ToLower(agentID)
		}
		fallthrough
	case "revoke":
		yes, _ := cmd.Flags().GetBool("yes")
		if !yes {
			return fmt.Errorf("--yes is required to confirm %s; it does not bypass server authorization or GitLab protection", cmd.Name())
		}
	default:
	}
	if len(args) == 2 && !uuidRegexp.MatchString(args[1]) {
		return fmt.Errorf("pull-request-id must be the full Multica UUID returned by `multica issue gitlab link` or `multica issue pull-requests`")
	}

	ctx, cancel := context.WithTimeout(cmd.Context(), cli.APITimeout())
	defer cancel()
	client, err := newAPIClient(cmd)
	if err != nil {
		return err
	}
	issue, err := resolveIssueRef(ctx, client, args[0])
	if err != nil {
		return fmt.Errorf("resolve issue: %w", err)
	}
	path := "/api/issues/" + url.PathEscape(issue.ID) + "/gitlab/merge-request"
	if len(args) == 2 {
		path = "/api/issues/" + url.PathEscape(issue.ID) + "/gitlab/merge-requests/" + url.PathEscape(args[1])
	}
	var result map[string]any
	switch cmd.Name() {
	case "link":
		err = client.PostJSON(ctx, path, body, &result)
	case "get":
		err = client.GetJSON(ctx, path, &result)
	case "merge":
		err = client.PostJSON(ctx, path+"/merge", body, &result)
	case "authorize":
		err = client.PostJSON(ctx, path+"/authorization", body, &result)
	case "revoke":
		err = client.DeleteJSON(ctx, path+"/authorization")
		result = map[string]any{"revoked": true, "pull_request_id": args[1]}
	default:
		return fmt.Errorf("unknown GitLab operation")
	}
	if err != nil {
		return fmt.Errorf("GitLab %s: %w", cmd.Name(), err)
	}
	if cmd.Name() == "merge" && strVal(result, "state") != "merged" {
		return fmt.Errorf("GitLab did not confirm a completed merge; read the merge request before retrying")
	}
	if output == "json" {
		return cli.PrintJSON(os.Stdout, result)
	}
	if cmd.Name() == "revoke" {
		fmt.Fprintln(os.Stdout, "Merge authorization revoked.")
		return nil
	}
	cli.PrintTable(os.Stdout, []string{"ID", "PROJECT", "MR", "STATE", "SOURCE", "TARGET", "SHA", "MERGE STATUS"}, [][]string{{
		strVal(result, "pull_request_id"), strVal(result, "project_path"), fmt.Sprint(result["number"]),
		strVal(result, "state"), strVal(result, "source_branch"), strVal(result, "target_branch"),
		strVal(result, "sha"), strVal(result, "detailed_merge_status"),
	}})
	return nil
}
