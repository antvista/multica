import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useChatStore } from "@multica/core/chat";
import { FloatingChat } from "./floating-chat";

vi.mock("@multica/core/chat", async () => {
  const { create } = await import("zustand");
  return { useChatStore: create(() => ({ isOpen: false, floatingChatEnabled: true })) };
});

const route = vi.hoisted(() => ({ pathname: "/acme/issues" }));
vi.mock("../navigation", () => ({ useNavigation: () => route }));
vi.mock("../common/loading-indicator", () => ({ LoadingIndicator: () => <div role="status">Loading</div> }));
vi.mock("@multica/core/paths", () => ({
  useWorkspacePaths: () => ({ chat: () => "/acme/chat" }),
}));
vi.mock("./components/chat-fab", () => ({ ChatFab: () => <button>Chat</button> }));
vi.mock("./components/chat-window", () => ({
  ChatWindow: () => <input aria-label="Chat draft" defaultValue="" />,
}));

beforeEach(() => {
  route.pathname = "/acme/issues";
  useChatStore.setState({ isOpen: false, floatingChatEnabled: true });
});
afterEach(cleanup);

it("does not mount the composer until the first open, then retains its draft on close", async () => {
  render(<FloatingChat />);
  expect(screen.getByRole("button", { name: "Chat" })).toBeInTheDocument();
  expect(screen.queryByLabelText("Chat draft")).not.toBeInTheDocument();

  await act(async () => { useChatStore.setState({ isOpen: true }); });
  const input = await screen.findByLabelText("Chat draft");
  fireEvent.change(input, { target: { value: "unfinished message" } });
  await act(async () => { useChatStore.setState({ isOpen: false }); });
  expect(screen.getByLabelText("Chat draft")).toBe(input);
  expect(input).toHaveValue("unfinished message");
  await act(async () => { useChatStore.setState({ isOpen: true }); });
  expect(screen.getByLabelText("Chat draft")).toBe(input);
});

it("does not mount the floating overlay on the full-page chat route", () => {
  route.pathname = "/acme/chat";
  useChatStore.setState({ isOpen: true });
  render(<FloatingChat />);
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Chat draft")).not.toBeInTheDocument();
});

it("does not mount the overlay when disabled", () => {
  useChatStore.setState({ isOpen: true, floatingChatEnabled: false });
  render(<FloatingChat />);
  expect(screen.queryByLabelText("Chat draft")).not.toBeInTheDocument();
});
