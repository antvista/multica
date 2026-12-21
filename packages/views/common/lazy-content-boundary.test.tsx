import { lazy } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LazyContentBoundary } from "./lazy-content-boundary";

vi.mock("../i18n", () => ({ useT: (namespace: string) => ({ t: () => namespace === "common" ? "Cancel" : "Try again" }) }));
afterEach(() => vi.restoreAllMocks());

it("isolates a rejected chunk so the surrounding page and close action stay usable", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const Broken = lazy(() => Promise.reject(new Error("chunk unavailable")));
  const onClose = vi.fn();
  render(<><p>Page content</p><LazyContentBoundary fallback={null} onClose={onClose}><Broken /></LazyContentBoundary></>);
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  expect(screen.getByText("Page content")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(onClose).toHaveBeenCalledOnce();
});

it("renders a caller-provided error fallback when a modal chunk cannot load", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const Broken = lazy(() => Promise.reject(new Error("chunk unavailable")));
  const onClose = vi.fn();
  render(
    <LazyContentBoundary
      fallback={null}
      onClose={onClose}
      errorFallback={<div role="dialog"><button onClick={onClose}>Close modal</button></div>}
    >
      <Broken />
    </LazyContentBoundary>,
  );

  expect(await screen.findByRole("dialog")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Close modal" }));
  expect(onClose).toHaveBeenCalledOnce();
});
