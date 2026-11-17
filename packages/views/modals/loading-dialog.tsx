"use client";

import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@multica/ui/components/ui/dialog";
import { Button } from "@multica/ui/components/ui/button";
import { useT } from "../i18n";
import { LoadingIndicator } from "../common/loading-indicator";

export function LoadingDialog({ onClose }: { onClose: () => void }) {
  const { t } = useT("common");
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent aria-describedby={undefined}>
        <DialogHeader><DialogTitle>{t(($) => $.loading)}</DialogTitle></DialogHeader>
        <LoadingIndicator />
        <DialogFooter><Button variant="outline" onClick={onClose}>{t(($) => $.cancel)}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ChunkLoadErrorDialog({ onClose }: { onClose: () => void }) {
  const { t } = useT("ui");
  const { t: tCommon } = useT("common");
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent aria-describedby={undefined}>
        <DialogHeader><DialogTitle>{t(($) => $.error_boundary.title)}</DialogTitle></DialogHeader>
        <p className="text-body text-muted-foreground">{t(($) => $.error_boundary.description)}</p>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>{tCommon(($) => $.cancel)}</Button>
          <Button onClick={() => window.location.reload()}>{t(($) => $.error_boundary.try_again)}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
