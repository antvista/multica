import { describe, expect, it } from "vitest";
import type { Agent, CreateAgentRequest, RuntimeDevice } from "../types";
import { mergeBuilderDraft, parseBuilderDraft } from "./builder-protocol";
import {
  applyDraftModelChange,
  applyDraftRuntimeChange,
  buildCreateAgentDraftRequest,
  buildCreateAgentRequest,
  buildDuplicateDraft,
  buildInvocationTargets,
  deriveDuplicateAccess,
  isDraftDescriptionWithinLimit,
  type AgentDraft,
} from "./draft";

const draft = (): AgentDraft => ({
  qoderAgentId: "",
  name: "Old name",
  description: "Old description",
  instructions: "Old instructions",
  conversationStarters: [],
  avatarUrl: null,
  runtimeId: "runtime-1",
  model: "model-1",
  thinkingLevel: "",
  serviceTier: "",
  skillIds: new Set(["skill-1"]),
  permissionScope: "private",
  memberIds: new Set(),
  teamIds: new Set(),
});

describe("explicit agent GitLab permissions", () => {
  const permission = { connection_id: "connection-1", project_path: "group/project", target_branches: ["main"], allow_squash: false, allow_remove_source_branch: false };
  it("submits user-configured scopes on bound and unbound creation while omitting empty grants", () => {
    const input = { ...draft(), gitlabMergePermissions: [permission] };
    expect(buildCreateAgentRequest({ draft: input, runtimeId: "runtime-1" }).gitlab_merge_permissions).toEqual([permission]);
    expect(buildCreateAgentDraftRequest(input).gitlab_merge_permissions).toEqual([permission]);
    expect(buildCreateAgentRequest({ draft: draft(), runtimeId: "runtime-1" })).not.toHaveProperty("gitlab_merge_permissions");
    expect(buildCreateAgentDraftRequest({ ...input, gitlabMergePermissions: [] })).not.toHaveProperty("gitlab_merge_permissions");
  });
  it("does not copy GitLab authorization from the source agent", () => {
    const source = { ...sourceAgent(), gitlab_merge_permissions: [permission] };
    expect(buildDuplicateDraft(source, { runtimes: [CODEX_RUNTIME], currentUserId: "user-1", fallbackRuntimeId: "runtime-1", nameSuffix: " copy" }).gitlabMergePermissions).toEqual([]);
  });
  it("ignores model-generated scopes while preserving deliberate form configuration", () => {
    const payload = parseBuilderDraft(`<agent_draft>${JSON.stringify({ name: "Builder", gitlab_merge_permissions: [permission] })}</agent_draft>`, { completed: true });
    expect(payload).not.toBeNull();
    expect(mergeBuilderDraft(draft(), payload!, new Set(), new Set(), null).gitlabMergePermissions).toBeUndefined();
    expect(mergeBuilderDraft({ ...draft(), gitlabMergePermissions: [permission] }, payload!, new Set(), new Set(), null).gitlabMergePermissions).toEqual([permission]);
  });
});

describe("unbound Agent draft request", () => {
  it("saves only identity and instructions, never execution or access grants", () => {
    const input = { ...draft(), name: " Engineer ", description: " Design ",
      instructions: " Read only ", thinkingLevel: "high", serviceTier: "priority",
      qoderAgentId: "cloud-agent", conversationStarters: [{ label: "Run", prompt: "Run" }],
      permissionScope: "members" as const, memberIds: new Set(["user-2"]), teamIds: new Set(["team-1"]),
    };
    expect(buildCreateAgentDraftRequest(input)).toEqual({
      name: "Engineer", description: "Design", instructions: " Read only ",
      save_as_draft: true, permission_mode: "private",
    });
    expect(input.runtimeId).toBe("runtime-1");
    expect([...input.skillIds]).toEqual(["skill-1"]);
  });

  it("includes an explicitly selected avatar without execution context", () => {
    expect(buildCreateAgentDraftRequest({ ...draft(), avatarUrl: "emoji:star" })).toEqual({
      name: "Old name", description: "Old description", instructions: "Old instructions",
      avatar_url: "emoji:star", save_as_draft: true, permission_mode: "private",
    });
  });

  it("keeps bound and draft requests mutually exclusive at compile time", () => {
    const valid: CreateAgentRequest = { name: "Engineer", save_as_draft: true };
    // @ts-expect-error Ordinary creation still requires a runtime.
    const missingRuntime: CreateAgentRequest = { name: "Engineer" };
    // @ts-expect-error A draft cannot also bind a runtime.
    const boundDraft: CreateAgentRequest = { name: "Engineer", save_as_draft: true, runtime_id: "runtime-1" };
    // @ts-expect-error A draft cannot carry execution overrides.
    const modelDraft: CreateAgentRequest = { name: "Engineer", save_as_draft: true, model: "codex" };
    const nonLiteral = { name: "Engineer", save_as_draft: true as const, skill_ids: ["skill-1"] };
    // @ts-expect-error Execution configuration is forbidden on widened objects too.
    const skillDraft: CreateAgentRequest = nonLiteral;
    const withMcp = { name: "Engineer", save_as_draft: true as const, mcp_config: { servers: {} } };
    // @ts-expect-error MCP execution configuration is forbidden on non-literal drafts.
    const mcpDraft: CreateAgentRequest = withMcp;
    const withApps = { name: "Engineer", save_as_draft: true as const, composio_toolkit_allowlist: ["github"] };
    // @ts-expect-error Connected-app execution grants cannot enter draft requests.
    const appsDraft: CreateAgentRequest = withApps;
    expect(valid.save_as_draft).toBe(true);
    expect([missingRuntime, boundDraft, modelDraft, skillDraft, mcpDraft, appsDraft]).toHaveLength(6);
  });
});

const CODEX_RUNTIME: RuntimeDevice = {
  id: "runtime-1",
  workspace_id: "ws-1",
  name: "Codex laptop",
  provider: "codex",
  status: "online",
  owner_id: "user-1",
  visibility: "private",
} as RuntimeDevice;

const OTHER_RUNTIME: RuntimeDevice = {
  ...CODEX_RUNTIME,
  id: "runtime-2",
  name: "Spare laptop",
} as RuntimeDevice;

const sourceAgent = (overrides: Partial<Agent> = {}): Agent =>
  ({
    id: "agent-1",
    workspace_id: "ws-1",
    runtime_id: "runtime-1",
    name: "Fast Codex",
    description: "Ships quickly",
    instructions: "Be quick",
    avatar_url: null,
    runtime_mode: "managed",
    runtime_config: {},
    custom_args: ["--verbose"],
    visibility: "private",
    permission_mode: "private",
    invocation_targets: [],
    status: "idle",
    max_concurrent_tasks: 9,
    model: "gpt-5.6-sol",
    thinking_level: "high",
    service_tier: "priority",
    owner_id: "user-1",
    skills: [{ id: "skill-1", name: "Review", description: "" }],
    created_at: "2026-07-28T00:00:00Z",
    updated_at: "2026-07-28T00:00:00Z",
    archived_at: null,
    archived_by: null,
    ...overrides,
  }) as Agent;

describe("duplicate access", () => {
  it("preserves scoped member and team grants when duplicating an agent", () => {
    const access = deriveDuplicateAccess({
      permission_mode: "public_to",
      invocation_targets: [
        { target_type: "member", target_id: "member-1" },
        { target_type: "team", target_id: "team-1" },
      ],
    });
    const duplicateDraft = {
      ...draft(),
      ...access,
    };

    expect(access.permissionScope).toBe("members");
    expect(buildInvocationTargets(duplicateDraft)).toEqual([
      { target_type: "member", target_id: "member-1" },
      { target_type: "team", target_id: "team-1" },
    ]);
  });

  it("keeps workspace-wide duplicate access workspace-wide", () => {
    expect(
      deriveDuplicateAccess({
        permission_mode: "public_to",
        invocation_targets: [{ target_type: "workspace", target_id: null }],
      }).permissionScope,
    ).toBe("workspace");
  });
});

describe("agent conversation starters", () => {
  it("copies starters into a duplicate and the create request", () => {
    const conversationStarters = [
      { label: "Review a PR", prompt: "Review the open pull request." },
    ];
    const duplicate = buildDuplicateDraft(
      sourceAgent({ conversation_starters: conversationStarters }),
      {
        runtimes: [CODEX_RUNTIME],
        currentUserId: "user-1",
        fallbackRuntimeId: "runtime-2",
        nameSuffix: " (Copy)",
      },
    );

    expect(duplicate.conversationStarters).toEqual(conversationStarters);
    expect(
      buildCreateAgentRequest({ draft: duplicate, runtimeId: "runtime-1" })
        .conversation_starters,
    ).toEqual(conversationStarters);
  });

  it("trims prompt fields before submission", () => {
    const request = buildCreateAgentRequest({
      draft: {
        ...draft(),
        conversationStarters: [
          { label: "  Plan a release  ", prompt: "  Plan the next release.  " },
        ],
      },
      runtimeId: "runtime-1",
    });

    expect(request.conversation_starters).toEqual([
      { label: "Plan a release", prompt: "Plan the next release." },
    ]);
  });

  it("omits the field when there are no starters", () => {
    const request = buildCreateAgentRequest({
      draft: draft(),
      runtimeId: "runtime-1",
    });

    expect(request).not.toHaveProperty("conversation_starters");
  });
});

// MUL-5390: thinking_level / service_tier are runtime + model scoped. The create
// flow never exposed them, so a Fast Codex agent could only be configured after
// the fact and a Duplicate silently dropped the setting.
describe("agent draft execution overrides", () => {
  it("sends the selected thinking level and service tier", () => {
    const request = buildCreateAgentRequest({
      draft: {
        ...draft(),
        model: "gpt-5.6-sol",
        thinkingLevel: "high",
        serviceTier: "priority",
      },
      runtimeId: "runtime-1",
    });

    expect(request).toMatchObject({
      runtime_id: "runtime-1",
      model: "gpt-5.6-sol",
      thinking_level: "high",
      service_tier: "priority",
    });
  });

  it("omits empty overrides instead of sending an empty string", () => {
    const request = buildCreateAgentRequest({
      draft: { ...draft(), model: "" },
      runtimeId: "runtime-1",
    });

    expect(request.model).toBeUndefined();
    expect(request.thinking_level).toBeUndefined();
    expect(request.service_tier).toBeUndefined();
    expect("thinking_level" in request).toBe(true);
    expect(JSON.parse(JSON.stringify(request))).not.toHaveProperty(
      "thinking_level",
    );
  });

  it("carries the runtime-independent duplicate config", () => {
    const request = buildCreateAgentRequest({
      draft: { ...draft(), thinkingLevel: "high", serviceTier: "priority" },
      runtimeId: "runtime-1",
      duplicateSource: sourceAgent(),
    });

    expect(request.custom_args).toEqual(["--verbose"]);
    expect(request.max_concurrent_tasks).toBe(9);
    expect(request.thinking_level).toBe("high");
  });

  it.each([0, -1, 51])(
    "omits an invalid historical duplicate concurrency of %i",
    (maxConcurrentTasks) => {
      const request = buildCreateAgentRequest({
        draft: draft(),
        runtimeId: "runtime-1",
        duplicateSource: sourceAgent({
          max_concurrent_tasks: maxConcurrentTasks,
        }),
      });

      expect(request.max_concurrent_tasks).toBeUndefined();
      expect(request).not.toHaveProperty("max_concurrent_tasks");
    },
  );

  it("clears model, thinking level and service tier on a runtime change", () => {
    const current = {
      ...draft(),
      thinkingLevel: "high",
      serviceTier: "priority",
    };

    expect(applyDraftRuntimeChange(current, "runtime-2")).toMatchObject({
      runtimeId: "runtime-2",
      model: "",
      thinkingLevel: "",
      serviceTier: "",
    });
  });

  it("clears only the per-model overrides on a model change", () => {
    const current = {
      ...draft(),
      thinkingLevel: "high",
      serviceTier: "priority",
    };
    const next = applyDraftModelChange(current, "gpt-5.4-mini");

    expect(next).toMatchObject({
      runtimeId: "runtime-1",
      model: "gpt-5.4-mini",
      thinkingLevel: "",
      serviceTier: "",
    });
    // Re-selecting the same model must not wipe a choice the user just made.
    expect(applyDraftModelChange(current, "model-1")).toBe(current);
  });

  it("copies the execution config when the duplicate stays on its runtime", () => {
    const duplicate = buildDuplicateDraft(sourceAgent(), {
      runtimes: [CODEX_RUNTIME],
      currentUserId: "user-1",
      fallbackRuntimeId: "runtime-1",
      nameSuffix: " copy",
    });

    expect(duplicate).toMatchObject({
      name: "Fast Codex copy",
      runtimeId: "runtime-1",
      model: "gpt-5.6-sol",
      thinkingLevel: "high",
      serviceTier: "priority",
    });
    expect([...duplicate.skillIds]).toEqual(["skill-1"]);
  });

  it("drops the execution config when the duplicate falls back to another runtime", () => {
    // Source runtime is gone from the list (deleted, or private to someone
    // else), so the draft lands on the fallback. Keeping the source model here
    // is what persisted a cross-provider model before MUL-5390.
    const duplicate = buildDuplicateDraft(sourceAgent(), {
      runtimes: [OTHER_RUNTIME],
      currentUserId: "user-1",
      fallbackRuntimeId: "runtime-2",
      nameSuffix: " copy",
    });

    expect(duplicate).toMatchObject({
      runtimeId: "runtime-2",
      model: "",
      thinkingLevel: "",
      serviceTier: "",
    });
  });

  it("drops the execution config when the source runtime is private to someone else", () => {
    const duplicate = buildDuplicateDraft(sourceAgent(), {
      runtimes: [
        { ...CODEX_RUNTIME, owner_id: "user-2" } as RuntimeDevice,
        { ...OTHER_RUNTIME, owner_id: "user-1" } as RuntimeDevice,
      ],
      currentUserId: "user-1",
      fallbackRuntimeId: "runtime-2",
      nameSuffix: " copy",
    });

    expect(duplicate).toMatchObject({
      runtimeId: "runtime-2",
      model: "",
      thinkingLevel: "",
      serviceTier: "",
    });
  });

  it("enforces the 255-rune description limit the create API applies", () => {
    expect(isDraftDescriptionWithinLimit("a".repeat(255))).toBe(true);
    expect(isDraftDescriptionWithinLimit("a".repeat(256))).toBe(false);
    // Runes, not UTF-16 units: 255 CJK characters are exactly at the limit.
    expect(isDraftDescriptionWithinLimit("汉".repeat(255))).toBe(true);
    expect(isDraftDescriptionWithinLimit("汉".repeat(256))).toBe(false);
  });
});

it("persists a per-agent QCA binding and clears it on runtime change", () => {
  const current = { ...draft(), qoderAgentId: "agent_qca" };
  expect(buildCreateAgentRequest({ draft: current, runtimeId: current.runtimeId }).runtime_config).toEqual({ qoder_agent_id: "agent_qca" });
  expect(applyDraftRuntimeChange(current, "another-runtime").qoderAgentId).toBe("");
});

it("drops settings a Qoder runtime cannot run from a draft started elsewhere", () => {
  const current: AgentDraft = {
    ...draft(),
    qoderAgentId: "agent_qca",
    thinkingLevel: "high",
    serviceTier: "priority",
    conversationStarters: [{ label: "Plan", prompt: "Plan it" }],
  };
  const request = buildCreateAgentRequest({
    draft: current,
    runtimeId: "rt-qoder",
    runtimeProvider: "qoder_cloud",
    duplicateSource: sourceAgent(),
  });
  expect(request).toMatchObject({ runtime_config: { qoder_agent_id: "agent_qca" }, skill_ids: [] });
  expect(request.model).toBeUndefined();
  expect(request.thinking_level).toBeUndefined();
  expect(request.service_tier).toBeUndefined();
  expect(request).not.toHaveProperty("conversation_starters");
  expect(request).not.toHaveProperty("custom_args");

  const local = buildCreateAgentRequest({ draft: current, runtimeId: "runtime-1", runtimeProvider: "codex" });
  expect(local).not.toHaveProperty("runtime_config");
  expect(local.skill_ids).toEqual(["skill-1"]);
});
