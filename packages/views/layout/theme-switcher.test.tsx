import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { I18nProvider } from "@multica/core/i18n/react";
import settings from "../locales/en/settings.json";
import { ThemeSwitcher } from "./theme-switcher";
const { setTheme } = vi.hoisted(()=>({setTheme:vi.fn()}));
vi.mock("@multica/ui/components/common/theme-provider",()=>({useTheme:()=>({theme:"system",setTheme})}));
it("provides light, dark and system modes through the existing theme provider",async()=>{
 render(<I18nProvider locale="en" resources={{en:{settings}}}><ThemeSwitcher/></I18nProvider>);
 const user=userEvent.setup();
 for(const name of ["Light","Dark","System"]){
  await user.click(screen.getByRole("button",{name:"Theme"}));
  await user.click(await screen.findByRole("menuitem",{name}));
  expect(setTheme).toHaveBeenLastCalledWith(name.toLowerCase());
 }
});
