import { describe, expect, it } from "vitest";
import { productMaterialPage } from "./product-material";

describe("product material route boundary", () => {
  it.each(["issues", "my-issues", "projects", "agents", "skills", "squads", "autopilots", "runtimes", "usage", "inbox", "chat"])("enables material for the %s workspace surface", (page) => {
    expect(productMaterialPage(`/acme/${page}`)).toBe(page);
    expect(productMaterialPage(`/acme/${page}/entity-1`)).toBe(page);
  });

  it.each(["/acme/settings", "/acme/settings/preferences", "/acme/agents/entity-1/settings", "/acme/runtimes/machine/runtime/tool", "/login", "/workspaces/new", "/acme/unknown", "/settings/unknown"])("leaves %s outside the material boundary", (path) => {
    expect(productMaterialPage(path)).toBeUndefined();
  });

  it("does not exclude an entity just because its name contains settings", () => {
    expect(productMaterialPage("/acme/projects/settings-guide")).toBe("projects");
  });
});
