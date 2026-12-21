import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SearchCommand } from "./search-command";
import { useSearchStore } from "./search-store";

const loaded = vi.hoisted(() => new Set<string>());
vi.mock("../i18n", () => ({ useT: () => ({ t: () => "Search" }) }));
vi.mock("../common/loading-indicator", () => ({ LoadingIndicator: () => <div role="status">Loading</div> }));
vi.mock("../navigation", () => ({ useIntentNavigate: () => vi.fn(), resolveClickIntent: () => "push" }));
vi.mock("./use-root-model", () => {
  loaded.add("model");
  return { useRootModel: () => ({ delegate: null, attachments: [] }) };
});
vi.mock("./delegate/use-delegate", () => ({ useDelegateSubmit: () => vi.fn() }));
vi.mock("./footer", () => ({ PaletteFooter: () => null }));
vi.mock("./pages/page-view", () => ({ PageView: () => null }));
vi.mock("./root-view", async () => {
  const { usePalette } = await import("./palette-context");
  return { RootView: () => {
    const api = usePalette();
    return <button onClick={() => api.openHostDialog({ type: "new-autopilot" })}>New autopilot</button>;
  } };
});
vi.mock("./host-dialogs", () => {
  loaded.add("host");
  return { PaletteHostDialogs: ({ dialog, onClose }: { dialog: unknown; onClose: () => void }) => dialog ? <button onClick={onClose}>Autopilot form</button> : null };
});

afterEach(() => { cleanup(); useSearchStore.setState({ open: false }); });

it("loads search only on open and keeps the host form alive after search closes", async () => {
  useSearchStore.setState({ open: false });
  render(<SearchCommand />);
  expect(loaded.size).toBe(0);
  await act(async () => { useSearchStore.getState().setOpen(true); });
  const create = await screen.findByRole("button", { name: "New autopilot" });
  expect(loaded.has("model")).toBe(true);
  expect(loaded.has("host")).toBe(false);
  fireEvent.click(create);
  expect(useSearchStore.getState().open).toBe(false);
  fireEvent.click(await screen.findByRole("button", { name: "Autopilot form" }));
  expect(screen.queryByRole("button", { name: "Autopilot form" })).not.toBeInTheDocument();
});
