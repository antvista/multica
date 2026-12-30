package tasksummary

import (
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strings"
	"time"
)

// Card is a provider-independent factual report, not an image or HTML card.
type Card struct {
	Title, Status, Tone string
	Fields              []CardField
	Sections            []CardSection
	Actions             []CardAction
}

type CardField struct {
	Label, Value string
	Code         bool
}
type CardSection struct {
	Title  string
	Lines  []string
	Fields []CardField
}
type CardAction struct{ Label, URL string }

// Verification preserves unknown, skipped and inapplicable outcomes independently.
type Verification struct{ State, Source, Detail string }

func (v Verification) verified() bool {
	return v.Source != "" && (v.State == "passed" || (v.State == "not_applicable" && v.Detail != ""))
}
func (v Verification) describe(label string) string {
	state := "未核验"
	switch v.State {
	case "passed":
		if v.Source != "" {
			state = "通过"
		}
	case "failed":
		state = "失败"
	case "skipped":
		state = "未执行／跳过"
	case "not_applicable":
		if v.Detail != "" {
			state = "不适用"
		}
	case "confirmed":
		if v.Source != "" {
			state = "证据已确认（不等于流程通过）"
		}
	case "partially_confirmed":
		state = "证据部分确认"
	case "evidence_insufficient":
		state = "证据不足"
	default:
	}
	out := label + "：" + state
	if v.Detail != "" {
		out += "；" + safeFullText(v.Detail)
	}
	if v.Source != "" {
		out += "（" + safeFullText(v.Source) + "）"
	}
	return out
}

type CompletionFacts struct {
	Identifier, Title, Status, Assignee, ParentIdentifier string
	Project, GoalScope, Environment                       string
	UpdatedAt                                             time.Time
	ChildrenDone, ChildrenTotal                           int
	Result                                                string
	Review, QA, Deployment, Merge, Acceptance             Verification
	Version, Branch, SHA                                  string
	Sources, Risks                                        []string
	Actions                                               []CardAction
}

// BuildCompletionCard never equates a closed platform task with verified acceptance.
func BuildCompletionCard(f CompletionFacts) Card {
	kind, status := "任务交付摘要", "已完成并关闭（平台状态）"
	conclusion := "平台任务已关闭；整体验收、验证与交付结论尚未全部核验。"
	if f.ParentIdentifier != "" {
		kind, status = "子任务交付摘要", "子任务已完成（平台状态）"
		conclusion = "本子任务已完成，不代表父需求已验收或交付完成。"
	}
	if f.Status != "done" {
		status, conclusion = statusLabel(f.Status), "当前任务尚未完成，不发送最终完成结论。"
	}
	card := Card{Title: reportTitle(f.Identifier, kind), Status: status, Tone: "orange", Actions: validActions(f.Actions)}
	f.Risks = append(append([]string{}, f.Risks...), ResultBoundaries(f.Result)...)
	verified := f.Status == "done" && f.Acceptance.verified() && f.Review.verified() && f.QA.verified() && f.Deployment.verified() && f.Merge.verified() && f.ChildrenTotal >= 0 && f.ChildrenDone == f.ChildrenTotal
	if verified && len(f.Risks) == 0 {
		card.Tone = "green"
		conclusion = "必需验收项已通过，适用验证与交付流程已有可追溯记录。"
		if f.ParentIdentifier != "" {
			conclusion += "此结论仅适用于本子任务。"
		}
	} else if verified {
		conclusion = "适用流程已有通过记录，但仍存在需处理的风险或验证边界。"
	}
	for _, v := range []Verification{f.Review, f.QA, f.Deployment, f.Merge, f.Acceptance} {
		if v.State == "failed" {
			card.Tone = "red"
			conclusion = "存在失败项，不能认定最终交付或整体验收通过。"
		}
	}
	children := "无子任务"
	if f.ChildrenTotal < 0 {
		children = "未知／未核验"
	} else if f.ChildrenTotal > 0 {
		children = fmt.Sprintf("%d／%d 已完成（平台记录）", f.ChildrenDone, f.ChildrenTotal)
	}
	card.Fields = []CardField{{Label: "任务", Value: safeFullText(f.Title)}, {Label: "当前状态", Value: status}, {Label: "总体结论", Value: conclusion}, {Label: "负责人", Value: knownText(f.Assignee)}, {Label: "更新时间", Value: cardTime(f.UpdatedAt)}, {Label: "子任务", Value: children}}
	if f.Project != "" {
		card.Fields = append(card.Fields, CardField{Label: "项目", Value: safeFullText(f.Project)})
	}
	if f.ParentIdentifier != "" {
		card.Fields = append(card.Fields, CardField{Label: "父任务", Value: safeFullText(f.ParentIdentifier)})
	}
	card.Sections = []CardSection{
		{Title: "核心成果（已有记录，未独立核验）", Lines: append([]string{"原始目标与实际范围：" + knownText(f.GoalScope)}, resultLines(f.Result)...)},
		{Title: "验证与部署", Lines: []string{f.Review.describe("专业审核"), f.QA.describe("QA"), f.Deployment.describe("部署") + "；环境：" + knownText(f.Environment), f.Acceptance.describe("验收")}},
		{Title: "合并与来源", Lines: append([]string{f.Merge.describe("合并结果")}, cleanLines(f.Sources)...)},
	}
	card.Sections[2].Fields = append(card.Sections[2].Fields, CardField{Label: "交付版本", Value: knownText(f.Version), Code: f.Version != ""})
	for _, field := range []CardField{{Label: "目标分支", Value: f.Branch, Code: true}, {Label: "来源提交", Value: shortSHA(f.SHA), Code: true}} {
		if field.Value != "" {
			card.Sections[2].Fields = append(card.Sections[2].Fields, field)
		}
	}
	risks := cleanLines(f.Risks)
	if len(risks) == 0 {
		risks = []string{"遗留风险未独立核验；不能据此认定不存在风险。"}
	}
	card.Sections = append(card.Sections, CardSection{Title: "遗留风险与验证边界", Lines: risks})
	next := "补齐未核验的验收、验证与交付证据，再确认最终交付结论。"
	if verified && card.Tone == "green" {
		next = "归档任务与证据；后续工作按实际需求开展。"
	}
	if f.ParentIdentifier != "" {
		next = "在关联父任务提交成果与验证证据，按既有机制回传队长。"
	}
	card.Sections = append(card.Sections, CardSection{Title: "下一步", Lines: []string{next}}, CardSection{Title: "来源说明", Lines: []string{"本卡片据平台任务及关联记录整理；未在本轮重新执行测试、部署或合并。"}})
	return card
}

type ProgressFacts struct {
	Identifier, Title, Status, Stage, Assignee string
	UpdatedAt                                  time.Time
	Done, Total                                int
	Completed, InProgress, Blockers, Next      []string
	Actions                                    []CardAction
}

func BuildProgressCard(f ProgressFacts) Card {
	card := Card{Title: reportTitle(f.Identifier, "任务阶段进度"), Status: statusLabel(f.Status), Tone: "blue", Actions: validActions(f.Actions)}
	if len(f.Blockers) > 0 {
		card.Tone = "orange"
	}
	card.Fields = []CardField{{Label: "任务", Value: safeFullText(f.Title)}, {Label: "当前状态", Value: card.Status}, {Label: "当前阶段", Value: knownText(f.Stage)}, {Label: "负责人", Value: knownText(f.Assignee)}, {Label: "更新时间", Value: cardTime(f.UpdatedAt)}}
	if f.Total > 0 {
		card.Fields = append(card.Fields, CardField{Label: "任务统计", Value: fmt.Sprintf("%d／%d 已完成", f.Done, f.Total)})
	}
	card.Sections = nonemptySections([]CardSection{{Title: "已完成", Lines: cleanLines(f.Completed)}, {Title: "进行中", Lines: cleanLines(f.InProgress)}, {Title: "待依赖与阻塞", Lines: cleanLines(f.Blockers)}, {Title: "下一步与触发条件", Lines: cleanLines(f.Next)}})
	return card
}

type ExceptionFacts struct {
	Identifier, Title, Severity, Impact, Owner string
	UpdatedAt                                  time.Time
	Evidence, Measures, Pending, Next          []string
	Actions                                    []CardAction
}

func BuildExceptionCard(f ExceptionFacts) Card {
	tone := "orange"
	if f.Severity == "severe" || f.Severity == "failed" {
		tone = "red"
	}
	card := Card{Title: reportTitle(f.Identifier, "任务阻塞异常"), Status: "存在阻塞", Tone: tone, Actions: validActions(f.Actions)}
	card.Fields = []CardField{{Label: "任务", Value: safeFullText(f.Title)}, {Label: "当前状态", Value: "存在阻塞，不代表全部工作失败"}, {Label: "影响范围", Value: knownText(f.Impact)}, {Label: "当前责任方", Value: knownText(f.Owner)}, {Label: "更新时间", Value: cardTime(f.UpdatedAt)}}
	card.Sections = nonemptySections([]CardSection{{Title: "脱敏证据", Lines: cleanLines(f.Evidence)}, {Title: "已采取措施", Lines: cleanLines(f.Measures)}, {Title: "待满足条件与最小必要决策", Lines: cleanLines(f.Pending)}, {Title: "下一步", Lines: cleanLines(f.Next)}})
	return card
}

type ProjectFacts struct {
	Name, Status, Priority, Note, URL string
	Done, Total                       int
}
type ProjectOverviewFacts struct {
	Topic     string
	QueriedAt time.Time
	Projects  []ProjectFacts
}

// BuildProjectOverviewCards groups projects without dropping entries or inventing links.
func BuildProjectOverviewCards(f ProjectOverviewFacts) []Card {
	if len(f.Projects) == 0 {
		return []Card{BuildProjectOverviewCard(f)}
	}
	const projectsPerCard = 3
	var cards []Card
	for start := 0; start < len(f.Projects); start += projectsPerCard {
		group := f
		group.Projects = f.Projects[start:min(start+projectsPerCard, len(f.Projects))]
		card := BuildProjectOverviewCard(group)
		card.Fields[1].Value = fmt.Sprint(len(f.Projects))
		if len(f.Projects) > projectsPerCard {
			card.Title += fmt.Sprintf("（%d/%d）", start/projectsPerCard+1, (len(f.Projects)+projectsPerCard-1)/projectsPerCard)
		}
		cards = append(cards, card)
	}
	return cards
}

func BuildProjectOverviewCard(f ProjectOverviewFacts) Card {
	card := Card{Title: "项目概览｜" + SafeText(f.Topic, 40), Status: "项目概览（平台记录）", Tone: "blue"}
	card.Fields = []CardField{{Label: "查询时间", Value: cardTime(f.QueriedAt)}, {Label: "项目总数", Value: fmt.Sprint(len(f.Projects))}, {Label: "说明", Value: "任务全部完成不自动等于项目已验收结项。"}}
	for _, p := range f.Projects {
		lines := []string{"项目状态：" + knownText(p.Status), fmt.Sprintf("任务：%d／%d 已完成", p.Done, p.Total), "优先级：" + knownText(p.Priority)}
		if p.Note != "" {
			lines = append(lines, safeFullText(p.Note))
		}
		card.Sections = append(card.Sections, CardSection{Title: safeFullText(p.Name), Lines: lines})
		if ValidCardURL(p.URL) && len(card.Actions) < 3 {
			card.Actions = append(card.Actions, CardAction{Label: SafeText(p.Name, 8) + "｜查看项目", URL: p.URL})
		}
	}
	return card
}

// ValidCardURL rejects credentials and authentication parameters, preserving evidence anchors.
func ValidCardURL(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" || u.User != nil {
		return false
	}
	query, err := url.ParseQuery(u.RawQuery)
	if err != nil {
		return false
	}
	fragment, _ := url.ParseQuery(u.Fragment)
	for key := range fragment {
		query[key] = fragment[key]
	}
	for key := range query {
		k := strings.ToLower(key)
		if strings.Contains(k, "token") || strings.Contains(k, "auth") || strings.Contains(k, "password") || strings.Contains(k, "secret") || k == "key" || strings.Contains(k, "signature") {
			return false
		}
	}
	return true
}
func validActions(actions []CardAction) []CardAction {
	var out []CardAction
	seen := map[string]bool{}
	for _, a := range actions {
		if ValidCardURL(a.URL) && !seen[a.URL] && len(out) < 3 && strings.TrimSpace(a.Label) != "" {
			out = append(out, CardAction{Label: SafeText(a.Label, 30), URL: a.URL})
			seen[a.URL] = true
		}
	}
	return out
}

// NormalizeCard sanitizes dynamic text. Critical facts are never silently shortened.
func NormalizeCard(card Card) (Card, error) {
	if strings.TrimSpace(card.Title) == "" || strings.TrimSpace(card.Status) == "" || (len(card.Fields) == 0 && len(card.Sections) == 0) {
		return Card{}, errors.New("summary: structured card required")
	}
	out := Card{Title: SafeText(card.Title, 60), Status: safeFullText(card.Status), Tone: card.Tone, Actions: validActions(card.Actions)}
	switch out.Tone {
	case "green", "blue", "orange", "red":
	default:
		out.Tone = "orange"
	}
	for _, f := range card.Fields {
		out.Fields = append(out.Fields, CardField{Label: SafeText(f.Label, 60), Value: safeFullText(f.Value), Code: f.Code})
	}
	for _, s := range card.Sections {
		section := CardSection{Title: SafeText(s.Title, 100), Lines: cleanLines(s.Lines)}
		for _, f := range s.Fields {
			section.Fields = append(section.Fields, CardField{Label: SafeText(f.Label, 60), Value: safeFullText(f.Value), Code: f.Code})
		}
		out.Sections = append(out.Sections, section)
	}
	return out, nil
}
func reportTitle(id, kind string) string {
	if id == "" {
		return kind
	}
	return SafeText(id, 40) + "｜" + kind
}
func knownText(value string) string {
	if strings.TrimSpace(value) == "" {
		return "未知／未核验"
	}
	return safeFullText(value)
}
func safeFullText(s string) string { return SafeText(s, len([]rune(s))) }
func cardTime(t time.Time) string {
	if t.IsZero() {
		return "未知／未核验"
	}
	return t.In(time.FixedZone("UTC+08:00", 8*3600)).Format("2006-01-02 15:04:05") + "（UTC+08:00）"
}
func shortSHA(s string) string {
	r := []rune(s)
	if len(r) > 8 {
		return string(r[:8])
	}
	return s
}
func statusLabel(s string) string {
	switch s {
	case "done":
		return "已完成（平台状态）"
	case "blocked":
		return "阻塞"
	case "cancelled":
		return "已取消"
	case "in_progress":
		return "进行中"
	case "in_review":
		return "审核中"
	case "todo", "backlog":
		return "待处理"
	default:
		return "平台状态：" + knownText(s)
	}
}
func nonemptySections(sections []CardSection) []CardSection {
	var out []CardSection
	for _, s := range sections {
		if len(s.Lines) > 0 || len(s.Fields) > 0 {
			out = append(out, s)
		}
	}
	return out
}
func cleanLines(lines []string) []string {
	var out []string
	for _, s := range lines {
		if s = safeFullText(s); s != "" {
			out = append(out, s)
		}
	}
	return out
}

var boundaryWords = regexp.MustCompile(`(?i)未执行|未覆盖|跳过|失败|阻塞|验证边界|未测试|未合并|未部署|\bfailed\b|\bskipped\b|\bblocked\b|\bunverified\b|not tested|not run`)
var resultBold = regexp.MustCompile(`\*\*(.+?)\*\*`)
var resultStrong = regexp.MustCompile(`__(.+?)__`)
var resultCode = regexp.MustCompile("`([^`\\n]+)`")
var resultListPrefix = regexp.MustCompile(`^(?:[-*+]|\d+[.)])\s+`)
var resultHeading = regexp.MustCompile(`^#{1,6}\s+`)

// plainResultLine removes presentation markers before escaping recorded prose.
func plainResultLine(line string) string {
	line = strings.TrimSpace(line)
	line = resultListPrefix.ReplaceAllString(line, "")
	line = resultBold.ReplaceAllString(line, "$1")
	line = resultStrong.ReplaceAllString(line, "$1")
	return strings.TrimSpace(resultCode.ReplaceAllString(line, "$1"))
}

func isResultHeading(line string) bool {
	if resultHeading.MatchString(line) {
		return true
	}
	switch strings.TrimSpace(strings.TrimRight(plainResultLine(line), ":：")) {
	case "结论", "核心结论", "最重要的区别", "主要区别", "关键差异", "核心成果", "验证与部署", "合并与来源", "遗留风险", "下一步":
		return true
	default:
		return false
	}
}

// ResultBoundaries preserves disclosures without treating existing claims as independently verified.
func ResultBoundaries(result string) []string {
	var out []string
	for _, line := range strings.Split(result, "\n") {
		if boundaryWords.MatchString(line) {
			if safe := safeFullText(plainResultLine(line)); safe != "" {
				out = append(out, "已有记录（未独立核验）："+safe)
			}
		}
	}
	return out
}
func resultLines(result string) []string {
	var out []string
	inCode := false
	for _, line := range strings.Split(result, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "```") {
			inCode = !inCode
			continue
		}
		if inCode || line == "" || strings.HasPrefix(line, "|") || isResultHeading(line) {
			continue
		}
		line = plainResultLine(line)
		if safe := SafeText(line, 300); safe != "" {
			out = append(out, safe)
		}
		if len(out) == 3 {
			break
		}
	}
	if len(out) == 0 {
		return []string{"暂无可核验的成果片段；详细交付与证据请查看平台任务记录。"}
	}
	return out
}

// EscapeCardMarkdown prevents dynamic text from becoming links, mentions or formatting.
func EscapeCardMarkdown(s string) string {
	return strings.NewReplacer("\\", "\\\\", "*", "\\*", "_", "\\_", "`", "\\`", "[", "\\[", "]", "\\]", "#", "\\#").Replace(s)
}
func fieldMarkdown(f CardField) string {
	value := EscapeCardMarkdown(f.Value)
	if f.Code {
		value = "`" + strings.ReplaceAll(f.Value, "`", "'") + "`"
	}
	return "**" + EscapeCardMarkdown(f.Label) + "：** " + value
}

// CardMarkdown is the body of a native ActionCard and the durable audit summary.
func CardMarkdown(card Card) string {
	var b strings.Builder
	for _, f := range card.Fields {
		b.WriteString(fieldMarkdown(f))
		b.WriteString("\n\n")
	}
	for _, s := range card.Sections {
		fmt.Fprintf(&b, "---\n\n**%s**\n\n", EscapeCardMarkdown(s.Title))
		for _, line := range s.Lines {
			fmt.Fprintf(&b, "- %s\n", EscapeCardMarkdown(line))
		}
		for _, f := range s.Fields {
			b.WriteString("- ")
			b.WriteString(fieldMarkdown(f))
			b.WriteString("\n")
		}
		b.WriteString("\n")
	}
	return b.String()
}
