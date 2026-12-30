// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "./auth-store";
const mocks = vi.hoisted(() => ({ getMe: vi.fn(), apiToken: vi.fn(), save: vi.fn(), clear: vi.fn(), epoch: vi.fn() }));
vi.mock("./api", () => ({ api: { getMe: mocks.getMe, setToken: mocks.apiToken }, ApiError: class extends Error { status = 401; } }));
vi.mock("./secure-storage", () => ({ getToken: vi.fn(), setToken: mocks.save, clearToken: mocks.clear }));
vi.mock("./session-epoch", () => ({ invalidateSessionEpoch: mocks.epoch }));
vi.mock("./workspace-store", () => ({ useWorkspaceStore: { getState: () => ({ restoreSlug: vi.fn() }) } }));

beforeEach(() => { vi.clearAllMocks(); useAuthStore.setState({ user: null, isLoading: false }); });
describe("mobile browser sign-in", () => {
  it("validates identity before persisting the token", async () => {
    mocks.getMe.mockResolvedValue({ id: "user", email: "user@test.invalid" });
    await useAuthStore.getState().loginWithToken("token");
    expect(mocks.save).toHaveBeenCalledWith("token");
    expect(mocks.getMe.mock.invocationCallOrder[0]).toBeLessThan(mocks.save.mock.invocationCallOrder[0]);
    expect(mocks.epoch).toHaveBeenCalledOnce();
    expect(useAuthStore.getState().user?.id).toBe("user");
  });
  it("does not persist a rejected token", async () => {
    mocks.getMe.mockRejectedValue(new Error("unauthorized"));
    await expect(useAuthStore.getState().loginWithToken("invalid")).rejects.toThrow();
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.apiToken).toHaveBeenLastCalledWith(null);
    expect(useAuthStore.getState().user).toBeNull();
  });
  it("rejects malformed identity fallback", async () => {
    mocks.getMe.mockResolvedValue({ id: "" });
    await expect(useAuthStore.getState().loginWithToken("token")).rejects.toThrow();
    expect(mocks.save).not.toHaveBeenCalled();
  });
});
