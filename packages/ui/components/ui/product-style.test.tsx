import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { Button } from "./button";
import { Input } from "./input";
import { Textarea } from "./textarea";
import { Card, CardTitle } from "./card";
import { Dialog, DialogContent, DialogTitle } from "./dialog";
import { AlertDialog, AlertDialogContent, AlertDialogTitle } from "./alert-dialog";
import { Popover, PopoverContent, PopoverTitle } from "./popover";
import { Select, SelectTrigger, SelectValue } from "./select";
afterEach(cleanup);
it("uses the label type role for controls without shrinking mobile input text",()=>{
 render(<><Button>Save</Button><Input aria-label="Name"/><Textarea aria-label="Notes"/><Select items={[{value:"default",label:"Default"}]}><SelectTrigger aria-label="Choice"><SelectValue/></SelectTrigger></Select></>);
 expect(screen.getByRole("button",{name:"Save"})).toHaveClass("text-label");
 for(const label of ["Name","Notes"]){expect(screen.getByRole("textbox",{name:label})).toHaveClass("text-title-sm","md:text-label")}
 expect(screen.getByRole("combobox")).toHaveClass("text-label","py-1","data-[size=default]:h-[var(--button-height-default)]","data-[size=sm]:h-[var(--button-height-sm)]");
});
it("keeps card and dialog titles on the same readable title line height",()=>{
 render(<Card><CardTitle>Card title</CardTitle></Card>);expect(screen.getByText("Card title")).toHaveClass("text-title-sm");expect(screen.getByText("Card title")).not.toHaveClass("leading-snug","leading-none");cleanup();
 render(<Dialog open><DialogContent><DialogTitle>Dialog title</DialogTitle></DialogContent></Dialog>);expect(screen.getByText("Dialog title")).toHaveClass("text-title-sm");expect(screen.getByText("Dialog title")).not.toHaveClass("leading-none");
});
it("bounds alert dialogs and gives popover titles an explicit shared type role",()=>{
 render(<AlertDialog open><AlertDialogContent><AlertDialogTitle>Confirm</AlertDialogTitle></AlertDialogContent></AlertDialog>);
 expect(screen.getByRole("alertdialog")).toHaveClass("text-body","overflow-auto","max-h-[calc(100dvh-2rem)]");cleanup();
 render(<Popover open><PopoverContent><PopoverTitle>Details</PopoverTitle></PopoverContent></Popover>);
 expect(screen.getByText("Details")).toHaveClass("text-title-sm");expect(screen.getByRole("dialog")).toHaveClass("rounded-xl");
});
