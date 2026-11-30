import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WorkspaceSlugProvider } from "@multica/core/paths";
import { NavigationProvider, AppLink, useNavigation, type NavigationAdapter } from "../navigation";
import { RouteDataPrefetch } from "./route-data-prefetch";

function adapter(): NavigationAdapter {
  return {
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    pathname: "/acme/issues",
    searchParams: new URLSearchParams(),
    hash: "",
    getShareableUrl: (p) => p,
  };
}

let qc: QueryClient;
let prefetched: unknown[][];

function DirectNavigation(){const nav=useNavigation();return <button onClick={()=>nav.push("/acme/settings")}>Direct settings</button>}
let currentAdapter:NavigationAdapter;
function renderLinks({ wsId }: { wsId: string | undefined } = { wsId: "ws-1" }) {
 currentAdapter=adapter();
  return render(
    <QueryClientProvider client={qc}>
      <NavigationProvider value={currentAdapter}>
        <WorkspaceSlugProvider slug="acme">
          <RouteDataPrefetch wsId={wsId} userId="user-1">
            <AppLink href="/acme/agents">Agents</AppLink>
            <AppLink href="/acme/projects?view=board">Projects</AppLink>
            <AppLink href="/acme/settings">Settings</AppLink>
            <DirectNavigation />
          </RouteDataPrefetch>
        </WorkspaceSlugProvider>
      </NavigationProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  qc = new QueryClient();
  prefetched = [];
  vi.spyOn(qc, "prefetchQuery").mockImplementation(async (options) => {
    prefetched.push([...(options.queryKey as readonly unknown[])]);
  });
});

afterEach(() => {
  vi.useRealTimers();
});

const keys = () => prefetched.map((key) => JSON.stringify(key));

describe("RouteDataPrefetch", () => {
 it("does not commit a cold menu route until its real data is ready",async()=>{
  const finishers:(()=>void)[]=[];vi.mocked(qc.prefetchQuery).mockImplementation(()=>new Promise<void>(resolve=>{finishers.push(resolve)}));renderLinks();fireEvent.click(screen.getByText("Agents"));expect(currentAdapter.push).not.toHaveBeenCalled();
  await act(async()=>{finishers.slice(0,-1).forEach(f=>f())});expect(currentAdapter.push).not.toHaveBeenCalled();await act(async()=>finishers.at(-1)!());expect(currentAdapter.push).toHaveBeenCalledWith("/acme/agents");
 });
 it("invalidates a prepared menu when another navigation entry is used",async()=>{
  const finishers:(()=>void)[]=[];vi.mocked(qc.prefetchQuery).mockImplementation(()=>new Promise<void>(resolve=>finishers.push(resolve)));renderLinks();fireEvent.click(screen.getByText("Agents"));fireEvent.click(screen.getByText("Direct settings"));await act(async()=>finishers.forEach(f=>f()));expect(currentAdapter.push).toHaveBeenCalledTimes(1);expect(currentAdapter.push).toHaveBeenCalledWith("/acme/settings");
 });
  it.each([
    { path: "/acme/settings", disposition: "push" },
    { path: "/acme/issues?view=board", disposition: "push" },
    { path: "/acme/issues#comment-1", disposition: undefined },
  ])("cancels a pending menu for content navigation to $path", async ({ path, disposition }) => {
    const finishers: (() => void)[] = [];
    vi.mocked(qc.prefetchQuery).mockImplementation(
      () => new Promise<void>((resolve) => finishers.push(resolve)),
    );
    const platformHandler = (event: Event) => {
      currentAdapter.push((event as CustomEvent<{ path: string }>).detail.path);
    };
    window.addEventListener("multica:navigate", platformHandler);
    try {
      renderLinks();
      fireEvent.click(screen.getByText("Agents"));
      act(() => {
        window.dispatchEvent(new CustomEvent("multica:navigate", {
          detail: { path, disposition },
        }));
      });
      expect(currentAdapter.push).toHaveBeenCalledExactlyOnceWith(path);
      await act(async () => finishers.forEach((finish) => finish()));
      expect(currentAdapter.push).toHaveBeenCalledExactlyOnceWith(path);
    } finally {
      window.removeEventListener("multica:navigate", platformHandler);
    }
  });

  it.each(["background-tab", "foreground-tab"])(
    "keeps menu preparation when content opens a %s",
    async (disposition) => {
      const finishers: (() => void)[] = [];
      vi.mocked(qc.prefetchQuery).mockImplementation(
        () => new Promise<void>((resolve) => finishers.push(resolve)),
      );
      renderLinks();
      fireEvent.click(screen.getByText("Agents"));
      act(() => {
        window.dispatchEvent(new CustomEvent("multica:navigate", {
          detail: { path: "/acme/settings", disposition },
        }));
      });
      await act(async () => finishers.forEach((finish) => finish()));
      expect(currentAdapter.push).toHaveBeenCalledExactlyOnceWith("/acme/agents");
    },
  );

 it("falls through to the destination after the bounded readiness wait",async()=>{
  vi.mocked(qc.prefetchQuery).mockImplementation(()=>new Promise(()=>{}));renderLinks();fireEvent.click(screen.getByText("Agents"));await act(async()=>vi.advanceTimersByTime(8000));expect(currentAdapter.push).toHaveBeenCalledWith("/acme/agents");
 });
 it("commits only the last clicked menu after competing preparations finish",async()=>{
  const finishers:(()=>void)[]=[];vi.mocked(qc.prefetchQuery).mockImplementation(()=>new Promise<void>(resolve=>{finishers.push(resolve)}));renderLinks();fireEvent.click(screen.getByText("Agents"));fireEvent.click(screen.getByText("Projects"));expect(currentAdapter.push).not.toHaveBeenCalled();await act(async()=>{finishers.forEach(f=>f())});expect(currentAdapter.push).toHaveBeenCalledTimes(1);expect(currentAdapter.push).toHaveBeenCalledWith("/acme/projects?view=board");
 });
  it("warms the destination page's queries when a link is hovered", () => {
    renderLinks();
    fireEvent.mouseEnter(screen.getByText("Agents"));

    expect(prefetched.length).toBeGreaterThan(0);
    expect(prefetched.every((key) => key.includes("ws-1"))).toBe(true);
  });

  it("matches hrefs that carry a query string", () => {
    renderLinks();
    fireEvent.focus(screen.getByText("Projects"));

    expect(prefetched.length).toBeGreaterThan(0);
  });

  it("does nothing for routes without a registered page", () => {
    renderLinks();
    fireEvent.mouseEnter(screen.getByText("Settings"));

    expect(prefetched).toHaveLength(0);
  });

  it("warms the common list pages once the workspace is idle", () => {
    renderLinks();
    expect(prefetched).toHaveLength(0);

    vi.advanceTimersByTime(3000);

    const warmed = keys();
    expect(warmed.length).toBeGreaterThan(0);
    expect(new Set(warmed).size).toBeGreaterThanOrEqual(5);
  });

  it("stays idle without a resolved workspace", () => {
    renderLinks({ wsId: undefined });
    fireEvent.mouseEnter(screen.getByText("Agents"));
    vi.advanceTimersByTime(3000);

    expect(prefetched).toHaveLength(0);
  });
});
