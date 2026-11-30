"use client";

import { useEffect, useState } from "react";
import { useTheme } from "@multica/ui/components/common/theme-provider";
import { Check, Monitor, Moon, Sun } from "@multica/ui/icons";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@multica/ui/components/ui/dropdown-menu";
import { Button } from "@multica/ui/components/ui/button";
import { useT } from "../i18n";

export function ThemeSwitcher() {
 const {t}=useT("settings");const {theme,setTheme}=useTheme();
 const [mounted,setMounted]=useState(false);
 useEffect(()=>setMounted(true),[]);
 const selected=mounted&&(theme==="light"||theme==="dark")?theme:"system";
 const Icon=selected==="dark"?Moon:selected==="light"?Sun:Monitor;
 const options=[{value:"light",label:t(($)=>$.preferences.theme.light),Icon:Sun},{value:"dark",label:t(($)=>$.preferences.theme.dark),Icon:Moon},{value:"system",label:t(($)=>$.preferences.theme.system),Icon:Monitor}];
 return <DropdownMenu><DropdownMenuTrigger render={<Button variant="ghost" size="sm" data-sidebar-control className="h-11 w-full min-w-0 justify-start gap-2 px-3 text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground" aria-label={t(($)=>$.preferences.theme.title)}/>}><Icon className="size-4"/><span className="flex-1 text-left">{t(($)=>$.preferences.theme.title)}</span><span className="text-caption text-muted-foreground">{options.find(option=>option.value===selected)?.label}</span></DropdownMenuTrigger><DropdownMenuContent side="top" align="start" className="min-w-48">{options.map(option=><DropdownMenuItem key={option.value} onClick={()=>setTheme(option.value)}><option.Icon className="size-4"/><span className="flex-1">{option.label}</span>{selected===option.value&&<Check className="size-4"/>}</DropdownMenuItem>)}</DropdownMenuContent></DropdownMenu>;
}
