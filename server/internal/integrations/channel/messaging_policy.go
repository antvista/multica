package channel

// MessagingEnabled governs new installations and running channel connectors.
// Historical channel types and management remain readable and revocable.
func MessagingEnabled(kind Type) bool {
	switch kind {
	case TypeFeishu, "dingtalk", "wecom":
		return true
	default:
		return false
	}
}
