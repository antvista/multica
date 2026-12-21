import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { PageLoadError } from "./page-load-error";

vi.mock("@multica/views/i18n", () => ({ useT: () => ({ t: () => "Try again" }) }));

it("offers an accessible retry action and disables it while pending", () => {
  const onRetry = vi.fn();
  const view = render(<PageLoadError onRetry={onRetry} />);
  expect(screen.getByRole("alert")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(onRetry).toHaveBeenCalledOnce();
  view.rerender(<PageLoadError onRetry={onRetry} pending />);
  expect(screen.getByRole("button")).toBeDisabled();
});
