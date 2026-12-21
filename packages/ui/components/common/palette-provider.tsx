"use client";

import { useCallback, useEffect, useSyncExternalStore, type ReactNode } from "react";

export const PALETTE_STORAGE_KEY = "multica:appearance:palette";
export const PALETTES = ["aurora", "nebula", "jade"] as const;
export type Palette = (typeof PALETTES)[number];
const changeEvent = "multica:palette-change";
function normalize(value: unknown): Palette {
  return value === "nebula" || value === "jade" ? value : "aurora";
}
function readStoredPalette(): Palette {
  try { return normalize(localStorage.getItem(PALETTE_STORAGE_KEY)); }
  catch { return normalize(document.documentElement.dataset.palette); }
}
function snapshot(): Palette {
  return normalize(document.documentElement.dataset.palette);
}
function subscribe(notify: () => void) {
  const storage = (event: StorageEvent) => {
    if (event.key !== PALETTE_STORAGE_KEY && event.key !== null) return;
    document.documentElement.dataset.palette = normalize(event.newValue);
    notify();
  };
  window.addEventListener("storage", storage);
  window.addEventListener(changeEvent, notify);
  return () => { window.removeEventListener("storage", storage); window.removeEventListener(changeEvent, notify); };
}
export function usePalette() {
  const palette = useSyncExternalStore(subscribe, snapshot, () => "aurora" as Palette);
  const setPalette = useCallback((value: Palette) => {
    const next = normalize(value);
    document.documentElement.dataset.palette = next;
    try { localStorage.setItem(PALETTE_STORAGE_KEY, next); } catch { /* Device storage may be disabled. */ }
    window.dispatchEvent(new Event(changeEvent));
  }, []);
  return { palette, setPalette };
}
const bootScript = `try{var p=localStorage.getItem('${PALETTE_STORAGE_KEY}');document.documentElement.dataset.palette=p==='nebula'||p==='jade'?p:'aurora'}catch(e){document.documentElement.dataset.palette='aurora'}`;
export function PaletteProvider({ children, nonce }: { children: ReactNode; nonce?: string }) {
  useEffect(() => {
    document.documentElement.dataset.palette = readStoredPalette();
    window.dispatchEvent(new Event(changeEvent));
  }, []);
  return <><script nonce={nonce} dangerouslySetInnerHTML={{ __html: bootScript }} />{children}</>;
}
