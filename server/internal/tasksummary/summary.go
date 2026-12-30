package tasksummary

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"regexp"
	"strings"
	"unicode"

	"github.com/jackc/pgx/v5/pgtype"
)

type Target struct {
	WorkspaceID, AgentID, InstallationID pgtype.UUID
	ChannelType, ChatID, ChatType        string
	Config                               json.RawMessage
}
type Summary struct {
	Title, Markdown string
	Card            Card
}
type Sender interface {
	Supports(channelType string) bool
	Send(context.Context, Target, Summary) (string, error)
}

var secrets = regexp.MustCompile(`(?i)(authorization\s*[:=]\s*(?:bearer\s+)?|(?:api[_-]?key|token|password|secret)\s*[:=]\s*)[^\s,;]+`)
var credentials = regexp.MustCompile(`(?i)https?://[^\s/@]+:[^\s/@]+@[^\s]+`)
var links = regexp.MustCompile(`(?i)https?://[^\s<>]+`)

// SafeText deliberately removes result links: only the configured platform URL is emitted.
func SafeText(s string, limit int) string {
	s = secrets.ReplaceAllString(s, "${1}[redacted]")
	s = credentials.ReplaceAllString(s, "[redacted URL]")
	s = links.ReplaceAllString(s, "[link omitted]")
	s = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) && r != '\n' && r != '\t' {
			return -1
		}
		return r
	}, s)
	s = strings.NewReplacer("<", "", ">", "", "`", "'", "[", "(", "]", ")", "@", "＠").Replace(s)
	r := []rune(strings.TrimSpace(s))
	if len(r) > limit {
		s = string(r[:limit]) + "…"
	}
	return strings.TrimSpace(s)
}

func IsCompletionTransition(changed bool, previousCategory, currentCategory string) bool {
	return changed && previousCategory != "" && previousCategory != "done" && currentCategory == "done"
}

func Render(title, identifier, status, agentName, result, appURL, workspaceSlug, issueID string) Summary {
	title = SafeText(title, 160)
	out := Summary{Title: SafeText(identifier, 64) + " · " + title}
	out.Markdown = fmt.Sprintf("## %s\n\n任务：%s\n状态：%s\n负责人：%s", title, SafeText(identifier, 64), SafeText(status, 64), SafeText(agentName, 100))
	if text := SafeText(result, 1800); text != "" {
		out.Markdown += "\n\n结果片段（已有记录）：\n" + text
	} else {
		out.Markdown += "\n\n暂无可用结果片段。"
	}
	u, err := url.Parse(appURL)
	if err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Host != "" && u.User == nil {
		u.Path = strings.TrimRight(u.Path, "/") + "/" + url.PathEscape(workspaceSlug) + "/issues/" + url.PathEscape(issueID)
		u.RawQuery = ""
		u.Fragment = ""
		out.Markdown += "\n\n任务链接：" + u.String()
	}
	return out
}
