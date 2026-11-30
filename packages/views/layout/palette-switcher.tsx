"use client";

import { PALETTES, usePalette } from "@multica/ui/components/common/palette-provider";
import { Check, Palette } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@multica/ui/components/ui/dropdown-menu";
import { useT } from "../i18n";

export function PaletteSwitcher({ sidebar = false }: { sidebar?: boolean }) {
  const { t } = useT("settings");
  const { palette, setPalette } = usePalette();
  const labels = { aurora: t(($) => $.preferences.palette.aurora), nebula: t(($) => $.preferences.palette.nebula), jade: t(($) => $.preferences.palette.jade) };
  return <DropdownMenu>
    <DropdownMenuTrigger render={<Button variant={sidebar ? "ghost" : "outline"} size="sm" data-sidebar-control={sidebar || undefined} aria-label={t(($) => $.preferences.palette.title)} className={sidebar ? "h-11 w-full min-w-0 justify-start gap-2 px-3 text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground" : "min-w-48 justify-between"} />}>
      <Palette className="size-4" /><span className="flex-1 truncate text-left">{labels[palette]}</span>
    </DropdownMenuTrigger>
    <DropdownMenuContent side={sidebar ? "top" : "bottom"} align="start" className="min-w-56">
      {PALETTES.map((value) => <DropdownMenuItem key={value} onClick={() => setPalette(value)}>
        <span aria-hidden data-palette-swatch={value} className="size-3 rounded-full border border-border" />
        <span className="flex-1">{labels[value]}</span>{palette === value && <Check className="size-4" />}
      </DropdownMenuItem>)}
    </DropdownMenuContent>
  </DropdownMenu>;
}
