package tasksummary

import (
	"strings"
	"testing"
	"time"
)

func TestIsCompletionTransition(t *testing.T) {
	for _, tc := range []struct {
		name              string
		changed           bool
		previous, current string
		want              bool
	}{
		{"complete", true, "started", "done", true},
		{"custom complete", true, "unstarted", "done", true},
		{"progress", true, "unstarted", "started", false},
		{"blocked", true, "started", "started", false},
		{"cancelled", true, "started", "closed", false},
		{"done to done", true, "done", "done", false},
		{"edit", false, "started", "done", false},
		{"missing previous", true, "", "done", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := IsCompletionTransition(tc.changed, tc.previous, tc.current); got != tc.want {
				t.Fatalf("transition = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestRenderUsesExistingResultAndSafePlatformLink(t *testing.T) {
	s := Render("Finished @everyone", "MUL-123", "done", "Leader", "Existing output: token=private-secret https://untrusted.test/path", "https://multica.test", "team", "issue-id")
	for _, want := range []string{"MUL-123", "Leader", "Existing output", "https://multica.test/team/issues/issue-id"} {
		if !strings.Contains(s.Markdown, want) {
			t.Errorf("missing %q in %s", want, s.Markdown)
		}
	}
	for _, forbidden := range []string{"@everyone", "private-secret", "untrusted.test"} {
		if strings.Contains(s.Markdown, forbidden) {
			t.Errorf("unsafe content %q", forbidden)
		}
	}
	if strings.Contains(s.Markdown, "测试通过") {
		t.Fatal("invented verification")
	}
}

func TestCompletionCardFactsAndBoundaries(t *testing.T) {
	passed := Verification{State: "passed", Source: "本轮验证记录"}
	for _, tc := range []struct {
		name, want string
		mutate     func(*CompletionFacts)
	}{
		{"verified", "green", func(*CompletionFacts) {}},
		{"unknown QA", "orange", func(f *CompletionFacts) { f.QA = Verification{} }},
		{"skipped QA", "orange", func(f *CompletionFacts) { f.QA.State = "skipped" }},
		{"failed QA", "red", func(f *CompletionFacts) { f.QA.State = "failed" }},
		{"unverified prose", "orange", func(f *CompletionFacts) {
			f.Acceptance = Verification{}
			f.Result = "测试通过，部署成功，全部完成"
		}},
		{"undone child", "orange", func(f *CompletionFacts) { f.ChildrenDone, f.ChildrenTotal = 1, 2 }},
		{"unknown children", "orange", func(f *CompletionFacts) { f.ChildrenTotal = -1 }},
		{"risk", "orange", func(f *CompletionFacts) { f.Risks = []string{"遗留接口风险"} }},
		{"disclosed skip", "orange", func(f *CompletionFacts) { f.Result = strings.Repeat("成果\n", 5) + "专项测试未执行" }},
		{"inapplicable with reason", "green", func(f *CompletionFacts) {
			f.Merge = Verification{State: "not_applicable", Source: "交付记录", Detail: "无代码变更，无需合并"}
		}},
		{"inapplicable no reason", "orange", func(f *CompletionFacts) { f.Merge = Verification{State: "not_applicable", Source: "交付记录"} }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := CompletionFacts{Identifier: "SUM-1", Title: "真实标题", Status: "done", Review: passed, QA: passed, Deployment: passed, Merge: passed, Acceptance: passed, UpdatedAt: time.Date(2026, 12, 29, 0, 0, 0, 0, time.UTC)}
			tc.mutate(&f)
			card := BuildCompletionCard(f)
			if card.Tone != tc.want {
				t.Fatalf("tone=%s want=%s", card.Tone, tc.want)
			}
			text := CardMarkdown(card)
			for _, want := range []string{"SUM-1", "专业审核", "QA", "部署", "合并结果", "验收", "UTC+08:00", "无子任务", "未在本轮重新执行"} {
				if want == "SUM-1" || (want == "无子任务" && f.ChildrenTotal != 0) {
					continue
				}
				if !strings.Contains(text, want) {
					t.Fatalf("missing %q", want)
				}
			}
			if tc.name == "disclosed skip" && !strings.Contains(text, "专项测试未执行") {
				t.Fatal("critical boundary was omitted")
			}
		})
	}
	card := BuildCompletionCard(CompletionFacts{Identifier: "SUM-2", Title: "子任务", Status: "done", ParentIdentifier: "SUM-1"})
	if !strings.Contains(card.Title, "子任务") || !strings.Contains(CardMarkdown(card), "不代表父需求") {
		t.Fatal("child completion claimed parent delivery")
	}
	card = BuildCompletionCard(CompletionFacts{Identifier: "SUM-1", Status: "in_progress"})
	if card.Tone == "green" || !strings.Contains(CardMarkdown(card), "尚未完成") {
		t.Fatal("progress claimed completion")
	}
}

func TestCardTemplatesAndSafeContent(t *testing.T) {
	progress := BuildProgressCard(ProgressFacts{Identifier: "SUM-1", Title: "Task", Status: "in_progress", Done: 1, Total: 2, Blockers: []string{"依赖未就绪"}, Next: []string{"依赖通过后继续"}})
	if progress.Tone != "orange" || strings.Contains(CardMarkdown(progress), "%") {
		t.Fatal("invented progress or hidden blocker")
	}
	exception := BuildExceptionCard(ExceptionFacts{Identifier: "SUM-1", Severity: "severe", Impact: "单个接口", Evidence: []string{"token=private-secret https://user:password@host/path"}})
	if exception.Tone != "red" || !strings.Contains(CardMarkdown(exception), "不代表全部工作失败") {
		t.Fatal("wrong exception boundary")
	}
	if strings.Contains(CardMarkdown(exception), "private-secret") || strings.Contains(CardMarkdown(exception), "password@host") {
		t.Fatal("secret leaked")
	}
	project := BuildProjectOverviewCard(ProjectOverviewFacts{Topic: "交付", Projects: []ProjectFacts{{Name: "项目", Status: "active", Done: 2, Total: 2}}})
	if project.Tone != "blue" || !strings.Contains(CardMarkdown(project), "不自动等于项目已验收结项") {
		t.Fatal("task count claimed project acceptance")
	}
	projects := make([]ProjectFacts, 7)
	for i := range projects {
		projects[i] = ProjectFacts{Name: "项目", URL: "https://multica.test/project/" + strings.Repeat("a", i+1)}
	}
	cards := BuildProjectOverviewCards(ProjectOverviewFacts{Topic: "项目概览", Projects: projects})
	if len(cards) != 3 {
		t.Fatal("large overview was not split")
	}
	total := 0
	for _, card := range cards {
		total += len(card.Sections)
		if len(card.Actions) > 3 || card.Fields[1].Value != "7" {
			t.Fatal("overview total or actions incorrect")
		}
	}
	if total != 7 {
		t.Fatal("project entries were omitted")
	}
	for _, raw := range []string{"javascript:alert(1)", "https://user:pass@host/", "https://host/?token=secret", "https://host/#access_token=secret", "https://host/?key=secret", "https://host/?q=%zz"} {
		if ValidCardURL(raw) {
			t.Fatalf("unsafe URL %q", raw)
		}
	}
	if !ValidCardURL("https://host/issues/id#comment-123") {
		t.Fatal("real evidence anchor rejected")
	}
	card, err := NormalizeCard(Card{Title: "Task", Status: "进行中", Tone: "blue", Fields: []CardField{{Label: "证据", Value: "**冒充标题** @everyone token=private-secret"}}, Actions: []CardAction{{Label: "unsafe", URL: "https://host/?token=secret"}, {Label: "查看任务", URL: "https://host/task"}, {Label: "duplicate", URL: "https://host/task"}}})
	if err != nil || len(card.Actions) != 1 || strings.Contains(CardMarkdown(card), "private-secret") || strings.Contains(CardMarkdown(card), "@everyone") {
		t.Fatalf("unsafe normalization: %v", err)
	}
	if !strings.Contains(CardMarkdown(card), `\*\*冒充标题\*\*`) {
		t.Fatal("dynamic Markdown was not escaped")
	}
}

func TestCompletionResultSkipsHeadingsAndCleansFormatting(t *testing.T) {
	result := "## 结论\n\nNova IAM 的 **OIDC userinfo** 与 LDAP 不是同一份结构。\n最重要的区别：\n1. **字段映射**：mail 与 displayName 含义不同。\n2. __头像格式__：URL 与二进制不同。\n3. 更新时机不同。"
	lines := resultLines(result)
	if len(lines) != 3 || !strings.Contains(lines[0], "OIDC userinfo") || !strings.Contains(lines[1], "字段映射") || !strings.Contains(lines[2], "头像格式") {
		t.Fatalf("headings displaced actual facts: %v", lines)
	}
	for _, line := range lines {
		if strings.Contains(line, "**") || strings.Contains(line, "__") {
			t.Fatalf("raw emphasis leaked: %s", line)
		}
	}
	result = "**成本下降 -10.50%**\n-5.05% 为实际对比值\n专项测试 **未执行**；token=private-secret"
	lines = resultLines(result)
	if !strings.Contains(lines[0], "-10.50%") || !strings.HasPrefix(lines[1], "-5.05%") {
		t.Fatalf("negative values corrupted: %v", lines)
	}
	boundaries := ResultBoundaries(result)
	if len(boundaries) != 1 || !strings.Contains(boundaries[0], "未执行") || strings.Contains(boundaries[0], "**") || strings.Contains(boundaries[0], "private-secret") {
		t.Fatalf("boundary or redaction damaged: %v", boundaries)
	}
}

func TestRenderBoundsResultAndDoesNotInventMissingOutput(t *testing.T) {
	s := Render("Title", "MUL-1", "done", "Agent", "", "javascript:alert(1)", "team", "issue")
	if !strings.Contains(s.Markdown, "暂无可用结果片段") || strings.Contains(s.Markdown, "任务链接") {
		t.Fatalf("missing result: %s", s.Markdown)
	}
	s = Render(strings.Repeat("标题", 200), "MUL-1", "done", "Agent", strings.Repeat("结果", 2000), "https://user:password@multica.test", "team", "issue")
	if len([]rune(s.Markdown)) > 2300 || strings.Contains(s.Markdown, "user:password") {
		t.Fatal("summary was not bounded or URL credentials leaked")
	}
}
