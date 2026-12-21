import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ChunkLoadErrorDialog, LoadingDialog } from "./loading-dialog";

vi.mock("../i18n", () => ({
  useT: () => ({
    t: (select: (r: { loading: string; cancel: string; error_boundary: { title: string; description: string; try_again: string } }) => string) => select({
      loading: "Loading",
      cancel: "Cancel",
      error_boundary: { title: "Unable to load", description: "Try again later", try_again: "Try again" },
    }),
  }),
}));
vi.mock("../common/loading-indicator", () => ({ LoadingIndicator: () => <div role="status">Loading</div> }));

it("allows cancelling a pending form before its module has loaded", () => {
  const onClose = vi.fn();
  render(<LoadingDialog onClose={onClose} />);
  expect(screen.getByRole("dialog", { name: "Loading" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(onClose).toHaveBeenCalledOnce();
});

it("keeps a failed lazy form inside a cancellable dialog", () => {
  const onClose = vi.fn();
  render(<ChunkLoadErrorDialog onClose={onClose} />);
  expect(screen.getByRole("dialog", { name: "Unable to load" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(onClose).toHaveBeenCalledOnce();
});
