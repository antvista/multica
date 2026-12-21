import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { LoadingIndicator } from "./loading-indicator";

vi.mock("../i18n", () => ({ useT: () => ({ t: () => "Loading..." }) }));

it("announces pending content without blocking the surrounding page", () => {
  render(<LoadingIndicator />);
  expect(screen.getByRole("status")).toHaveTextContent("Loading...");
});
