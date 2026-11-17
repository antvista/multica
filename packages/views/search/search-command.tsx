"use client";

import { lazy, useCallback, useState } from "react";
import { LazyContentBoundary } from "../common/lazy-content-boundary";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import { LoadingIndicator } from "../common/loading-indicator";
import { useT } from "../i18n";
import { useSearchStore } from "./search-store";
import type { PaletteHostDialog } from "./types";

const PaletteBody = lazy(() => import("./palette-body").then((m) => ({ default: m.PaletteBody })));
const PaletteHostDialogs = lazy(() => import("./host-dialogs").then((m) => ({ default: m.PaletteHostDialogs })));

/** The shell remains mounted so hosted forms survive closing the palette. */
export function SearchCommand() {
  const { t } = useT("search");
  const open = useSearchStore((s) => s.open);
  const setOpen = useSearchStore((s) => s.setOpen);
  const [hostDialog, setHostDialog] = useState<PaletteHostDialog | null>(null);
  const close = useCallback(() => setOpen(false), [setOpen]);
  const openHostDialog = useCallback(
    (dialog: PaletteHostDialog) => {
      setOpen(false);
      setHostDialog(dialog);
    },
    [setOpen],
  );

  return (
    <>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          finalFocus={false}
          className="top-[20%] translate-y-0 overflow-hidden rounded-xl! p-0 sm:max-w-[640px]!"
          showCloseButton={false}
        >
          <DialogHeader className="sr-only">
            <DialogTitle>{t(($) => $.title)}</DialogTitle>
            <DialogDescription>{t(($) => $.description)}</DialogDescription>
          </DialogHeader>
          {open && (
            <LazyContentBoundary fallback={<LoadingIndicator />} onClose={close}>
              <PaletteBody close={close} openHostDialog={openHostDialog} />
            </LazyContentBoundary>
          )}
        </DialogContent>
      </Dialog>
      {hostDialog && (
        <LazyContentBoundary fallback={<LoadingIndicator />} onClose={() => setHostDialog(null)}>
          <PaletteHostDialogs dialog={hostDialog} onClose={() => setHostDialog(null)} />
        </LazyContentBoundary>
      )}
    </>
  );
}
