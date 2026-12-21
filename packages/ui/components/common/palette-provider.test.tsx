import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PaletteProvider, usePalette, PALETTE_STORAGE_KEY } from "./palette-provider";
function Control(){const {palette,setPalette}=usePalette();return <button onClick={()=>setPalette(palette==="nebula"?"jade":"nebula")}>{palette}</button>}
afterEach(()=>{cleanup();localStorage.clear();document.documentElement.removeAttribute("data-palette");vi.restoreAllMocks()});
it("restores an independent palette and preserves the existing light/dark preference",()=>{
 localStorage.setItem(PALETTE_STORAGE_KEY,"nebula");localStorage.setItem("theme","dark");
 const first=render(<PaletteProvider><Control/></PaletteProvider>);
 expect(screen.getByRole("button")).toHaveTextContent("nebula");expect(document.documentElement).toHaveAttribute("data-palette","nebula");
 fireEvent.click(screen.getByRole("button"));expect(localStorage.getItem(PALETTE_STORAGE_KEY)).toBe("jade");expect(localStorage.getItem("theme")).toBe("dark");
 first.unmount();render(<PaletteProvider><Control/></PaletteProvider>);expect(screen.getByRole("button")).toHaveTextContent("jade");
});
it("defaults invalid stored values and synchronizes other tabs",()=>{
 localStorage.setItem(PALETTE_STORAGE_KEY,"unexpected");render(<PaletteProvider><Control/></PaletteProvider>);expect(screen.getByRole("button")).toHaveTextContent("aurora");
 act(()=>window.dispatchEvent(new StorageEvent("storage",{key:PALETTE_STORAGE_KEY,newValue:"jade"})));expect(screen.getByRole("button")).toHaveTextContent("jade");
 act(()=>window.dispatchEvent(new StorageEvent("storage",{key:PALETTE_STORAGE_KEY,newValue:null})));expect(screen.getByRole("button")).toHaveTextContent("aurora");
});
it("allows switching when local storage is unavailable",()=>{
 vi.spyOn(Storage.prototype,"getItem").mockImplementation(()=>{throw new Error("blocked")});vi.spyOn(Storage.prototype,"setItem").mockImplementation(()=>{throw new Error("blocked")});
 render(<PaletteProvider><Control/></PaletteProvider>);fireEvent.click(screen.getByRole("button"));expect(screen.getByRole("button")).toHaveTextContent("nebula");expect(document.documentElement).toHaveAttribute("data-palette","nebula");
});
