import { readFileSync } from "node:fs";
import ts from "typescript";
import { ListTodo, Plus, Zap } from "@multica/ui/icons";
import { within } from "@testing-library/react";
import { ListGrid, ListGridCell } from "@multica/ui/components/ui/list-grid";
import { describe, expect, it } from "vitest";

import { SidebarProvider } from "@multica/ui/components/ui/sidebar";
import { renderWithI18n } from "../test/i18n";
import {
  CollectionPageHeader,
  CollectionPageHeaderAction,
} from "./collection-page";
import { CollapsedNavTrigger, PAGE_GUTTER, PageHeader } from "./page-header";

// jsdom has no grid layout. Evaluate the pages' actual layout declarations,
// then calculate their track geometry with the real ListGrid's merged classes.
// Restoring the old edge/gap or missing a min-width gap must break these tests.
function pageListLayout(page: string) {
  const source = ts.createSourceFile(
    `${page}-page.tsx`,
    readFileSync(`${process.cwd()}/${page}/components/${page}-page.tsx`, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const names = new Set(["GRID_COLS", "COLUMN_WIDTHS", "FIXED_TRACKS_WIDTH", "LEADER_WIDTH"]);
  const declarations = source.statements.filter((statement) =>
    (ts.isVariableStatement(statement) && statement.declarationList.declarations.some(
      (declaration) => ts.isIdentifier(declaration.name) && names.has(declaration.name.text),
    )) || (ts.isFunctionDeclaration(statement) && statement.name?.text === "columnTrackVars"),
  );
  const compiled = ts.transpile(
    declarations.map((statement) => statement.getText(source)).join("\n") +
      "\nreturn { classes: GRID_COLS, widths: COLUMN_WIDTHS, vars: columnTrackVars };",
    { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.None },
  );
  return new Function(compiled)() as {
    classes: string;
    widths: Record<string, number>;
    vars: (visible: (key: string) => boolean, actions: boolean) => Record<string, string>;
  };
}

function gridGeometry(page: string, desktop: boolean, visible = (_key: string) => true, actions = true) {
  const layout = pageListLayout(page);
  const { container } = renderWithI18n(
    <ListGrid className={layout.classes}><ListGridCell /></ListGrid>,
  );
  const grid = within(container).getByRole("table");
  const classes = grid.className.split(/\s+/);
  const prefix = desktop ? "@2xl:" : "";
  const template = classes.find((name) => name.startsWith(`${prefix}grid-cols-[`));
  if (!template) throw new Error(`Missing ${page} ${prefix}template`);
  const tracks = template.slice(`${prefix}grid-cols-[`.length, -1).split("_");
  const gapClass = (desktop && classes.find((name) => name.startsWith("@2xl:gap-x-"))) ||
    classes.find((name) => name.startsWith("gap-x-"));
  if (!gapClass) throw new Error(`Missing ${page} gap`);
  const gap = Number(gapClass.split("gap-x-")[1]) * 4;
  const vars = layout.vars(visible, actions);
  const pixels = (track: string): number => {
    if (track.startsWith("minmax(")) return Number(track.match(/minmax\((\d+)px,1fr\)/)?.[1]);
    if (track.startsWith("var(")) return pixels(vars[track.slice(4, -1)]!);
    if (track.endsWith("rem")) return Number.parseFloat(track) * 16;
    return Number.parseFloat(track);
  };
  const cellClasses = within(grid).getByRole("cell").className.split(/\s+/);
  const padding = Number(cellClasses.find((name) => name.startsWith("px-"))?.slice(3)) * 4;
  return {
    layout,
    tracks: tracks.map(pixels),
    gap,
    padding,
    minWidth: Number.parseFloat(Object.entries(vars).find(([key]) => key.endsWith("-minw"))![1]),
  };
}

const LIST_PAGES = [
  { page: "projects", checkbox: true, minWidth: 1008, hiddenMinWidth: 488, firstColumnMinWidth: 604 },
  { page: "skills", checkbox: true, minWidth: 1008, hiddenMinWidth: 360, firstColumnMinWidth: 504 },
  { page: "agents", checkbox: true, minWidth: 1432, hiddenMinWidth: 396, firstColumnMinWidth: 540 },
  { page: "squads", checkbox: false, minWidth: 812, hiddenMinWidth: 444, firstColumnMinWidth: 564 },
  { page: "autopilots", checkbox: true, minWidth: 1248, hiddenMinWidth: 384, firstColumnMinWidth: 528 },
];

describe("Page list 16px content gutter", () => {
  for (const { page, checkbox, minWidth, hiddenMinWidth, firstColumnMinWidth } of LIST_PAGES) {
    it.each([false, true])(`${page} starts its first control at 16px (desktop=%s)`, (desktop) => {
      const geometry = gridGeometry(page, desktop);
      // Agents only show their checkbox at @2xl; otherwise the name/ avatar
      // uses the shared cell's 8px padding, as squads do at both breakpoints.
      const hasCheckbox = checkbox && (page !== "agents" || desktop);
      expect(geometry.tracks[0]! + geometry.gap + (hasCheckbox ? 0 : geometry.padding)).toBe(16);
      expect(geometry.tracks.at(-1)).toBe(geometry.tracks[0]);
    });

    it.each([
      { columns: "all", visible: (_key: string) => true, expected: minWidth },
      { columns: "hidden", visible: (_key: string) => false, expected: hiddenMinWidth },
      { columns: "first only", visible: (key: string) => key === Object.keys(pageListLayout(page).widths)[0], expected: firstColumnMinWidth },
    ])(`${page} minWidth covers every track and gap with $columns columns`, ({ visible, expected }) => {
      const geometry = gridGeometry(page, true, visible);
      const trackWidth = geometry.tracks.reduce((sum, width) => sum + width, 0) +
        (geometry.tracks.length - 1) * geometry.gap;
      expect(geometry.minWidth).toBe(expected);
      expect(geometry.minWidth).toBe(trackWidth);
    });
  }

  it("squads removes only the action track width when actions are unavailable", () => {
    const geometry = gridGeometry("squads", true, () => true, false);
    expect(geometry.minWidth).toBe(784);
    expect(geometry.minWidth).toBe(
      geometry.tracks.reduce((sum, width) => sum + width, 0) + (geometry.tracks.length - 1) * geometry.gap,
    );
  });
});

// The layout rules under test are documented on `PageHeader` itself; each
// test here pins one of them against the rendered output.

function renderHeader(
  ui: React.ReactElement,
  providerProps?: { hasExternalTrigger?: boolean },
) {
  const { container } = renderWithI18n(
    <SidebarProvider {...providerProps}>{ui}</SidebarProvider>,
  );
  return within(container).getByRole("banner");
}

// Below `xl` the collapsed-nav trigger renders as a third flex item, so the
// title stays left only while nothing distributes the free space: the content
// group grows and the header never uses `justify-between`.
function expectTitleLeftOfFreeSpace(header: HTMLElement) {
  const trigger = header.querySelector("[data-slot='sidebar-trigger']");
  expect(trigger).not.toBeNull();
  expect(header.firstElementChild).toBe(trigger);
  expect(header).not.toHaveClass("justify-between");
}

describe("PageHeader title alignment", () => {
  it("keeps a collection title beside the nav trigger instead of centering it", () => {
    const header = renderHeader(
      <CollectionPageHeader
        icon={Zap}
        title="Autopilot"
        count={2}
        actions={
          <CollectionPageHeaderAction icon={Plus} label="New autopilot" />
        }
      />,
    );

    expectTitleLeftOfFreeSpace(header);

    const heading = within(header).getByRole("heading");
    expect(heading.textContent).toBe("Autopilot");
    expect(heading.parentElement).toHaveClass("flex-1");
  });

  it("keeps the issues-style inline title packed against the nav trigger", () => {
    const header = renderHeader(
      <PageHeader>
        <ListTodo className="h-4 w-4 text-muted-foreground" />
        <h1 className="text-body font-medium">Issues</h1>
      </PageHeader>,
    );

    expectTitleLeftOfFreeSpace(header);
    expect(header.children).toHaveLength(3);
  });
});

describe("PageHeader base chrome", () => {

  it("does not let a call site override the shared header height", () => {
    const header=renderHeader(<PageHeader className="h-16"><h1>Skills</h1></PageHeader>);
    expect(header).toHaveClass("h-12");expect(header).not.toHaveClass("h-16");
  });
  it("does not let a call site override the shared gutter", () => {
    const header = renderHeader(
      <PageHeader className="px-8">
        <h1>Inbox</h1>
      </PageHeader>,
    );

    expect(header).toHaveClass(PAGE_GUTTER);
    expect(header).not.toHaveClass("px-8");
  });

  // A shell that keeps its own trigger on screen (the desktop window toolbar)
  // gets no fallback one: the header's copy is the same icon 50px below the
  // shell's, and a list/detail surface stacked a third alongside it (MUL-6218).
  it("drops its trigger under a shell that keeps its own on screen", () => {
    const header = renderHeader(
      <PageHeader>
        <h1>Inbox</h1>
      </PageHeader>,
      { hasExternalTrigger: true },
    );

    expect(header.querySelector("[data-slot='sidebar-trigger']")).toBeNull();
    expect(within(header).getByRole("heading")).toBe(header.firstElementChild);
  });

  // The pages that build their own chrome (settings) reach for the trigger
  // directly, so the rule has to live in the trigger and not in `PageHeader`.
  it("drops a directly rendered trigger under that shell too", () => {
    const { container } = renderWithI18n(
      <SidebarProvider hasExternalTrigger>
        <CollapsedNavTrigger />
      </SidebarProvider>,
    );

    expect(container.querySelector("[data-slot='sidebar-trigger']")).toBeNull();
  });

  // Outside a `SidebarProvider` there is no nav to reopen at all.
  it("renders nothing when no sidebar is mounted", () => {
    const { container } = renderWithI18n(<CollapsedNavTrigger />);

    expect(container.querySelector("[data-slot='sidebar-trigger']")).toBeNull();
  });
});
