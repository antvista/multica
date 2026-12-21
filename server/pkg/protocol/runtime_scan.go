package protocol

const (
	DaemonCapabilityRuntimeScanV1 = "runtime-scan-v1"
	EventDaemonRuntimeScan        = "daemon:runtime_scan"
	EventDaemonRuntimeScanResult  = "daemon:runtime_scan_result"
)

type RuntimeScanRequest struct {
	RequestID string `json:"request_id"`
	RuntimeID string `json:"runtime_id"`
}

type RuntimeScanResult struct {
	RequestID string   `json:"request_id"`
	Providers []string `json:"providers"`
	ScannedAt string   `json:"scanned_at"`
	Error     string   `json:"error,omitempty"`
}
