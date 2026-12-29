package tasksummary

import (
	"strings"
	"testing"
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
