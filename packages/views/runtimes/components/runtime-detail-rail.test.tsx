// @vitest-environment jsdom

import { describe, it, expect, vi } from "vitest";
import { render } from "@testing-library/react";
import { I18nProvider } from "@multica/core/i18n/react";
import enCommon from "../../locales/en/common.json";
import enRuntimes from "../../locales/en/runtimes.json";
import { RuntimeDetailPage } from "./runtime-detail-page";
import { NavigationProvider, type NavigationAdapter } from "../../navigation";

const queryState=vi.hoisted(()=>({isLoading:true}));
const navigation:NavigationAdapter={push:vi.fn(),replace:vi.fn(),back:vi.fn(),pathname:"/runtimes/rt-1",searchParams:new URLSearchParams(),hash:"",getShareableUrl:path=>path};

// MUL-7107: the loading header used to sit on a bare gutter while the header
// that replaced it rode the rail, so on a wide window the title jumped inward
// the moment the query resolved. The skeleton is not exported, so drive it
// through the page's own isLoading branch rather than reaching past the seam.
//
// PAGE_RAIL is overridden with a sentinel because its real value is an
// ordinary Tailwind class that a hand-written element could match by accident.
const RAIL_SENTINEL = "rail-sentinel";
vi.mock("../../layout/page-header", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../layout/page-header")>()),
  PAGE_RAIL: "rail-sentinel",
}));

vi.mock("@tanstack/react-query", async () => {
  const actual =
    await vi.importActual<typeof import("@tanstack/react-query")>(
      "@tanstack/react-query",
    );
  return {
    ...actual,
    useQuery: () => ({ data: [], isLoading: queryState.isLoading }),
    useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  };
});
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));
vi.mock("@multica/core/auth", () => ({
  useAuthStore: (sel: (s: { user: { id: string } }) => unknown) =>
    sel({ user: { id: "user-1" } }),
}));
vi.mock("@multica/core/paths", () => ({
  useWorkspacePaths: () => ({ runtimes: () => "/runtimes", agentDetail: () => "/agents" }),
}));
vi.mock("@multica/core/realtime", () => ({ useWSEvent: () => {} }));
vi.mock("@multica/core/agents", () => ({
  agentTaskSnapshotOptions: () => ({ queryKey: ["tasks"] }),
}));
vi.mock("@multica/core/runtimes", () => ({
  runtimeProfileListOptions: () => ({ queryKey: ["profiles"] }),
  deriveRuntimeHealth: () => "online",
  runtimeDisplayName: () => "machine",
  isRuntimeUsableForUser: () => true,
  parseRuntimeProfileBoundConflict: () => null,
  useDeleteRuntimeProfile: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@multica/core/runtimes/queries", () => ({
  runtimeListOptions: () => ({ queryKey: ["runtimes"] }),
  runtimeKeys: { list: () => ["runtimes"] },
}));
vi.mock("@multica/core/workspace/queries", () => ({
  agentListOptions: () => ({ queryKey: ["agents"] }),
  memberListOptions: () => ({ queryKey: ["members"] }),
}));

describe("RuntimeDetailPage loading state", () => {
  it("keeps the summary and body rail below an independent loading navigation bar", () => {
    queryState.isLoading=true;
    const { container } = render(
      <I18nProvider
        locale="en"
        resources={{ en: { common: enCommon, runtimes: enRuntimes } }}
      >
        <NavigationProvider value={navigation}><RuntimeDetailPage runtimeId="rt-1" /></NavigationProvider>
      </I18nProvider>,
    );

    const railed = container.querySelectorAll(`.${RAIL_SENTINEL}`);
    // Header band and body band; neither may be left on a bare gutter, or the
    // page shifts sideways when loading finishes.
    expect(railed.length).toBeGreaterThanOrEqual(2);
    const header=container.querySelector("[data-page-header]");
    expect(header).toHaveClass("h-12","px-4");
    expect(header).not.toContainElement(railed[0] as HTMLElement);
    expect(railed[0]?.parentElement).toBe(header?.nextElementSibling);
  });
  it("keeps a shared navigation header when the machine cannot be found",()=>{
    queryState.isLoading=false;
    const {container}=render(<I18nProvider locale="en" resources={{en:{common:enCommon,runtimes:enRuntimes}}}><NavigationProvider value={navigation}><RuntimeDetailPage runtimeId="missing-machine" /></NavigationProvider></I18nProvider>);
    expect(container.querySelector('[data-page-header]')).toHaveClass("h-12","px-4");
  });
});
