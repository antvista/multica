import { ThemeProvider as NextThemesProvider, useTheme } from "next-themes";

export { useTheme };
import { TooltipProvider } from "../ui/tooltip";
import { PaletteProvider } from "./palette-provider";

export function ThemeProvider({
  children,
  ...props
}: React.ComponentProps<typeof NextThemesProvider>) {
  return (
    <NextThemesProvider
      attribute="class"
      defaultTheme="system"
      enableSystem
      disableTransitionOnChange
      {...props}
    >
      <PaletteProvider nonce={props.nonce}>
        <TooltipProvider>{children}</TooltipProvider>
      </PaletteProvider>
    </NextThemesProvider>
  );
}
