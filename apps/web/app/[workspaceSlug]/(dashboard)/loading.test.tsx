import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import Loading from "./loading";

it("provides a content-only loading boundary for every dashboard route", () => {
  const { container } = render(<Loading />);
  expect(container.querySelector('[aria-busy="true"]')).toBeInTheDocument();
  expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
});
