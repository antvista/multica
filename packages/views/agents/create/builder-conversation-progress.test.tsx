import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@multica/core/i18n/react";
import type { TaskMessagePayload } from "@multica/core/types";
import enAgents from "../../locales/en/agents.json";
import enModals from "../../locales/en/modals.json";
import { BuilderConversation } from "./builder-conversation";

vi.mock("../../chat/components/chat-message-list", () => ({
  ChatMessageSkeleton: () => null,
  ChatMessageList: ({ getTaskProgressLabel, elapsedCaptionVariant }: {
    getTaskProgressLabel?: (items: readonly TaskMessagePayload[]) => string | undefined;
    elapsedCaptionVariant?: string;
  }) => {
    const items: TaskMessagePayload[] = [
      { task_id: "task", issue_id: "", seq: 1, type: "text", content: "Done. <agent_" },
      { task_id: "task", issue_id: "", seq: 2, type: "text", content: 'draft>{"name":"Reviewer"}' },
    ];
    return <div><span>{getTaskProgressLabel?.(items)}</span><span>{elapsedCaptionVariant}</span></div>;
  },
}));
vi.mock("../../chat/components/chat-input", () => ({
  ChatInput: ({ isRunning, onStop }: { isRunning: boolean; onStop: () => void }) =>
    <button disabled={!isRunning} onClick={onStop}>Stop current task</button>,
}));

describe("BuilderConversation configuration progress wiring", () => {
  it("labels hidden configuration work without finishing or disabling Stop", () => {
    const onStop = vi.fn();
    render(<I18nProvider locale="en" resources={{ en: { agents: enAgents, modals: enModals } }}>
      <BuilderConversation sessionId="session" messages={[]} loading={false}
        pendingTask={{ task_id: "task", status: "running" }} runtimeOnline
        onSend={vi.fn()} onStop={onStop} restoreDraftRequest={null} onRestoreDraftApplied={vi.fn()} error={null} />
    </I18nProvider>);
    expect(screen.getByText("Updating agent configuration…")).toBeInTheDocument();
    expect(screen.getByText("finished")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Stop current task" }));
    expect(onStop).toHaveBeenCalledOnce();
  });
});
