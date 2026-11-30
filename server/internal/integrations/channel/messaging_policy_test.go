package channel

import "testing"

func TestMessagingChannelPolicy(t *testing.T) {
	for _, name := range []Type{"feishu", "dingtalk", "wecom"} {
		if !MessagingEnabled(name) {
			t.Errorf("supported channel %q disabled", name)
		}
	}
	for _, name := range []Type{"slack", "telegram", "discord", "lark", "", "unknown"} {
		if MessagingEnabled(name) {
			t.Errorf("unsupported channel %q enabled", name)
		}
	}
}
