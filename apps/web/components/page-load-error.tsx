"use client";

import { Button } from "@multica/ui/components/ui/button";
import { useT } from "@multica/views/i18n";

export function PageLoadError({ onRetry, pending = false }: { onRetry: () => void; pending?: boolean }) {
  const { t } = useT("ui");
  return (
    <div role="alert" className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-body">
      <p className="font-medium">{t(($) => $.error_boundary.title)}</p>
      <p className="text-muted-foreground">{t(($) => $.error_boundary.description)}</p>
      <Button variant="outline" onClick={onRetry} disabled={pending} aria-busy={pending}>
        {t(($) => $.error_boundary.try_again)}
      </Button>
    </div>
  );
}
