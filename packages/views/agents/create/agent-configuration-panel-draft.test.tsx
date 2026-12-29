import { useState } from "react";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EMPTY_AGENT_DRAFT } from "@multica/core/agents";
import { renderWithI18n } from "../../test/i18n";
import { AgentConfigurationPanel } from "./agent-configuration-panel";
import { CreateAgentFooter } from "./create-agent-footer";

const executionMounted = vi.hoisted(() => vi.fn());
vi.mock("@multica/core/config", () => ({ useConfigStore: () => true }));
vi.mock("../components/agent-gitlab-permissions", () => ({ AgentGitLabPermissions: () => null }));
vi.mock("../../common/avatar-upload-control", () => ({ AvatarUploadControl: () => { executionMounted("avatar"); return null; } }));
vi.mock("../components/skill-multi-select", () => ({ SkillMultiSelect: () => { executionMounted("skills"); return null; } }));
vi.mock("../components/runtime-picker", () => ({ RuntimePicker: () => { executionMounted("runtime"); return null; } }));
vi.mock("../components/model-dropdown", () => ({ ModelDropdown: () => { executionMounted("model"); return null; } }));
vi.mock("../components/inspector/thinking-prop-row", () => ({ ThinkingSettingField: () => { executionMounted("thinking"); return null; } }));
vi.mock("../components/inspector/service-tier-setting-field", () => ({ ServiceTierSettingField: () => { executionMounted("tier"); return null; } }));
vi.mock("../components/conversation-starters-editor", () => ({ ConversationStartersEditor: () => { executionMounted("starters"); return null; } }));

afterEach(() => { cleanup(); vi.clearAllMocks(); });
function DraftPanel() {
  const [draft, setDraft] = useState(EMPTY_AGENT_DRAFT);
  return <AgentConfigurationPanel mode="draft" draft={draft} onChange={setDraft} onNameChange={name => setDraft(d => ({ ...d, name }))}
    runtimes={[]} runtimesLoading={false} members={[]} currentUserId="user-1" nameError={null} />;
}
describe("unbound draft controls", () => {
  it("edits only name, description and instructions without mounting execution controls", () => {
    renderWithI18n(<DraftPanel />);
    const inputs = screen.getAllByRole("textbox");
    expect(inputs).toHaveLength(3);
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "Engineer" } });
    fireEvent.change(inputs[2]!, { target: { value: "Read only" } });
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Engineer");
    expect(inputs[2]).toHaveValue("Read only");
    expect(executionMounted).not.toHaveBeenCalled();
    expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument();
  });

  it("uses draft save text and disables repeat clicks while saving", () => {
    const onCreate = vi.fn();
    const view = renderWithI18n(<CreateAgentFooter mode="draft" canCreate creating={false} squad error={null} onCreate={onCreate} />);
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    expect(onCreate).toHaveBeenCalledTimes(1);
    view.rerender(<CreateAgentFooter mode="draft" canCreate creating squad error={null} onCreate={onCreate} />);
    const saving = screen.getByRole("button", { name: "Saving draft…" });
    expect(saving).toBeDisabled();
    fireEvent.click(saving);
    expect(onCreate).toHaveBeenCalledTimes(1);
  });
});
