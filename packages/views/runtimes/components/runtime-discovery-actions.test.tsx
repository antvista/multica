import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { I18nProvider } from "@multica/core/i18n/react";
import { runtimeListOptions } from "@multica/core/runtimes/queries";
import type { AgentRuntime } from "@multica/core/types";
import en from "../../locales/en/runtimes.json";
import { RuntimeDiscoveryActions } from "./runtime-discovery-actions";

const calls = vi.hoisted(() => ({ listRuntimes: vi.fn(), scanRuntime: vi.fn(), owner:"owner" }));
vi.mock("@multica/core/api", () => ({ api: calls }));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws" }));
vi.mock("@multica/core/auth", () => ({ useAuthStore: (s: (state: unknown) => unknown) => s({ user: { id: calls.owner } }) }));
afterEach(() => {vi.resetAllMocks();calls.owner="owner";});
const runtime: AgentRuntime = { id: "rt", workspace_id: "ws", daemon_id: "machine", name: "Owned machine", provider: "codex", runtime_mode: "local", status: "online", owner_id: "owner", launch_header: "", device_info: "test machine", metadata: {}, visibility: "private", last_seen_at: "2026-11-24T00:00:00Z", created_at: "2026-11-24T00:00:00Z", updated_at: "2026-11-24T00:00:00Z" };
function setup() {
 const qc = new QueryClient({defaultOptions:{queries:{retry:false,staleTime:Infinity}}});
 qc.setQueryData(runtimeListOptions("ws").queryKey,[runtime,{...runtime,id:"shared",owner_id:"other",name:"Shared machine"}]);
 calls.listRuntimes.mockImplementation(()=>Promise.resolve(qc.getQueryData(runtimeListOptions("ws").queryKey)));
 render(<QueryClientProvider client={qc}><I18nProvider locale="en" resources={{en:{runtimes:en}}}><RuntimeDiscoveryActions /></I18nProvider></QueryClientProvider>);
 return qc;
}
it("requests a real scan only for owned machines, waits for completion and preserves state on failure", async()=>{
 let finish!: (value: unknown)=>void;
 calls.scanRuntime.mockImplementation(()=>new Promise(resolve=>{finish=resolve}));
 const qc=setup();
 const user=userEvent.setup();
 expect(screen.queryByRole("option",{name:"Shared machine"})).toBeNull();
 const button=screen.getByRole("button",{name:"Scan installed runtimes"});
 await user.click(button);
 expect(calls.scanRuntime).toHaveBeenCalledWith("rt","ws");
 expect(screen.getByRole("button",{name:"Scanning…"})).toBeDisabled();
 finish({providers:["claude","codex"],scanned_at:"2026-11-24T00:00:00Z"});
 await waitFor(()=>expect(screen.getByRole("status").textContent).toContain("2 installed runtime commands"));
 calls.scanRuntime.mockRejectedValue(new Error("offline"));
 await user.click(screen.getByRole("button",{name:"Scan installed runtimes"}));
 expect(await screen.findByRole("alert")).toHaveTextContent("Scan failed");
 expect(qc.getQueryData(runtimeListOptions("ws").queryKey)).toEqual(expect.arrayContaining([runtime]));
 qc.clear();
});
it("hides the previous machine's completed result when the candidate changes", async () => {
 const qc = setup();
 calls.scanRuntime.mockResolvedValue({ providers: ["claude"], scanned_at: "2026-11-24T00:00:00Z" });
 await userEvent.setup().click(screen.getByRole("button", { name: "Scan installed runtimes" }));
 expect(await screen.findByRole("status")).toHaveTextContent("claude");
 await act(async () => { qc.setQueryData(runtimeListOptions("ws").queryKey, [{ ...runtime, id: "rt-b", daemon_id: "machine-b" }]); });
 await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
 qc.clear();
});
it("does not show a late scan result on a different target or retain it when the target returns", async () => {
 const qc = setup();
 let finish!: (value: unknown) => void;
 calls.scanRuntime.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
 await userEvent.setup().click(screen.getByRole("button", { name: "Scan installed runtimes" }));
 await act(async () => { qc.setQueryData(runtimeListOptions("ws").queryKey, [
  { ...runtime, id: "rt-b", daemon_id: "machine-b" },
  { ...runtime, id: "rt-c", daemon_id: "machine-c" },
 ]); });
 await waitFor(() => expect(screen.getByRole("combobox", { name: "Machine to scan" })).toHaveValue("rt-b"));
 await act(async () => { finish({ providers: ["claude"], scanned_at: "2026-11-24T00:00:00Z" }); });
 expect(screen.queryByRole("status")).toBeNull();
 await act(async () => { qc.setQueryData(runtimeListOptions("ws").queryKey, [runtime]); });
 expect(screen.queryByRole("status")).toBeNull();
 qc.clear();
});
it("shows a specific unsupported-daemon failure instead of a multi-node guess",async()=>{
 const qc=setup();
 calls.scanRuntime.mockRejectedValue(Object.assign(new Error("unsupported"),{body:{code:"runtime_scan_unsupported"}}));
 await userEvent.setup().click(screen.getByRole("button",{name:"Scan installed runtimes"}));
 expect(await screen.findByRole("alert")).toHaveTextContent("does not support scanning");
 expect(screen.getByRole("alert")).not.toHaveTextContent("another node");
 qc.clear();
});
it("does not show a late refresh result after the owner changes",async()=>{
 const qc=setup();let finish!:(value:unknown)=>void;
 calls.listRuntimes.mockImplementation(()=>new Promise(resolve=>{finish=resolve}));
 await userEvent.setup().click(screen.getByRole("button",{name:"Refresh connection status"}));
 await act(async()=>{calls.owner="other";qc.setQueryData(runtimeListOptions("ws").queryKey,[{...runtime,name:"Updated"}]);});
 await act(async()=>finish([runtime]));
 expect(screen.queryByRole("status")).toBeNull();qc.clear();
});
it("confirms an unchanged connection refresh without pretending to scan installations",async()=>{
 const qc=setup();
 const previous=qc.getQueryData(runtimeListOptions("ws").queryKey);
 calls.listRuntimes.mockResolvedValue(previous);
 await userEvent.setup().click(screen.getByRole("button",{name:"Refresh connection status"}));
 expect(await screen.findByRole("status")).toHaveTextContent("No connection status changes");
 expect(calls.scanRuntime).not.toHaveBeenCalled();
 qc.clear();
});
it("refreshes the actual state query without scanning and retains old state on refresh failure",async()=>{
 const qc=setup();
 calls.listRuntimes.mockRejectedValue(new Error("offline"));
 await userEvent.setup().click(screen.getByRole("button",{name:"Refresh connection status"}));
 expect(await screen.findByRole("alert")).toHaveTextContent("Previous data is preserved");
 expect(calls.scanRuntime).not.toHaveBeenCalled();
 qc.clear();
});
