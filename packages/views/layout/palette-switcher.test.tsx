import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it } from "vitest";
import { I18nProvider } from "@multica/core/i18n/react";
import { PALETTE_STORAGE_KEY } from "@multica/ui/components/common/palette-provider";
import settings from "../locales/en/settings.json";
import { PaletteSwitcher } from "./palette-switcher";
afterEach(()=>{localStorage.clear();document.documentElement.removeAttribute("data-palette")});
it("switches all three schemes without changing dark mode",async()=>{
 localStorage.setItem("theme","dark");render(<I18nProvider locale="en" resources={{en:{settings}}}><PaletteSwitcher/></I18nProvider>);
 const user=userEvent.setup();
 for(const [name,value] of [["Misty Violet","nebula"],["Ocean Jade","jade"],["Obsidian Ice Blue","aurora"]]){
  await user.click(screen.getByRole("button",{name:"Color scheme"}));await user.click(await screen.findByRole("menuitem",{name}));
  expect(document.documentElement).toHaveAttribute("data-palette",value);expect(localStorage.getItem(PALETTE_STORAGE_KEY)).toBe(value);expect(localStorage.getItem("theme")).toBe("dark");
 }
});
