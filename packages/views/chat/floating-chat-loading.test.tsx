import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useChatStore } from "@multica/core/chat";
import { FloatingChat } from "./floating-chat";

vi.mock("@multica/core/chat", async () => {
  const { create } = await import("zustand");
  return { useChatStore: create(() => ({ isOpen: true, floatingChatEnabled: true })) };
});
vi.mock("../navigation", () => ({ useNavigation: () => ({ pathname: "/acme/issues" }) }));
vi.mock("@multica/core/paths", () => ({ useWorkspacePaths: () => ({ chat: () => "/acme/chat" }) }));
vi.mock("../common/loading-indicator", () => ({ LoadingIndicator: () => <div role="status">Loading</div> }));
vi.mock("./components/chat-fab", () => ({ ChatFab: () => null }));
vi.mock("./components/chat-window", () => new Promise(() => {}));
afterEach(cleanup);

it("hides the pending window immediately when chat is closed", async () => {
  render(<FloatingChat />);
  expect(screen.getByRole("status")).toBeInTheDocument();
  await act(async () => { useChatStore.setState({ isOpen: false }); });
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
});
