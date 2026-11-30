const MATERIAL_PAGES = new Set([
  "issues", "my-issues", "projects", "agents", "skills", "squads",
  "autopilots", "runtimes", "usage", "inbox", "chat",
]);

export function productMaterialPage(pathname: string): string | undefined {
  const segments = pathname.split("/").filter(Boolean);
  const page = segments[1];
  if (!page || !MATERIAL_PAGES.has(page) || segments.slice(1).includes("settings")) return undefined;
  if (page === "runtimes" && segments[3] === "runtime") return undefined;
  return page;
}
