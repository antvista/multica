import type { ReactNode } from "react";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithI18n } from "../../test/i18n";
import { ChooseRuntimePage } from "./choose-runtime-page";

const nav = vi.hoisted(() => ({ push: vi.fn(), searchParams: new URLSearchParams("runtime=old&duplicate=old&squad=squad-1&template=template") }));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));
vi.mock("@multica/core/auth", () => ({ useAuthStore: () => "user-1" }));
vi.mock("@multica/core/paths", () => ({ useWorkspacePaths: () => ({ agents: () => "/acme/agents", newAgentManual: () => "/acme/agents/new/manual" }) }));
vi.mock("../../navigation", () => ({ useNavigation: () => nav, useBackOrReplace: () => vi.fn() }));
vi.mock("@multica/core/realtime", () => ({ useWSEvent: () => {} }));
vi.mock("@multica/core/runtimes/queries", () => ({ runtimeKeys: { all: () => ["runtimes"] }, runtimeListOptions: () => ({ queryKey: ["runtimes"], queryFn: async () => [] }) }));
vi.mock("@multica/core/runtimes/qoder", () => ({ qoderOptions: () => ({ queryKey: ["qoder"], queryFn: async () => ({}) }) }));
vi.mock("@multica/core/workspace/queries", () => ({ memberListOptions: () => ({ queryKey: ["members"], queryFn: async () => [] }) }));
vi.mock("@multica/core/agents", () => ({ agentBuilderSessionListOptions: () => ({ queryKey: ["sessions"], queryFn: async () => [] }) }));
vi.mock("./runtime-choice-list", () => ({ RuntimeChoiceList: () => null, qoderChoiceState: () => "stopped" }));
vi.mock("../../runtimes/components/connect-remote-dialog", () => ({ ConnectRemoteDialog: () => null }));
vi.mock("../../runtimes/components/remote-runtime-dialog", () => ({ RemoteRuntimeDialog: () => null }));
vi.mock("../../runtimes/components/qoder-detail-page", () => ({ QODER_RUNTIME_LOCATOR: "qoder" }));
vi.mock("./create-shell", () => ({ AgentCreateShell: ({ children }: { children: ReactNode }) => <>{children}</> }));

afterEach(() => { cleanup(); vi.clearAllMocks(); });
describe("ChooseRuntimePage draft entry", () => {
  it("opens an unbound manual flow without carrying execution context", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderWithI18n(<QueryClientProvider client={qc}><ChooseRuntimePage /></QueryClientProvider>);
    const button = screen.getByRole("button", { name: "Configure first, save a draft" });
    expect(button).toBeEnabled();
    fireEvent.click(button);
    expect(nav.push).toHaveBeenCalledExactlyOnceWith("/acme/agents/new/manual?mode=draft");
  });
});
