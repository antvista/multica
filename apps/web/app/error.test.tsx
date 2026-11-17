import { fireEvent, render, screen, cleanup } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import ErrorPage from "./error";
import DashboardError from "./[workspaceSlug]/(dashboard)/error";

vi.mock("@multica/views/i18n", () => ({ useT: () => ({ t: () => "Try again" }) }));
afterEach(cleanup);

it.each([ErrorPage, DashboardError])("connects the route error UI to Next's reset without exposing server errors", (RouteError) => {
  const reset = vi.fn();
  render(<RouteError error={new Error("private backend diagnostic")} reset={reset} />);
  expect(screen.getByRole("alert")).toBeInTheDocument();
  expect(screen.queryByText("private backend diagnostic")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(reset).toHaveBeenCalledOnce();
});
