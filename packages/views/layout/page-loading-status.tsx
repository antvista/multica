"use client";

import { useT } from "../i18n";
import { Loader2 } from "@multica/ui/icons";

export function PageLoadingStatus() {
  const { t } = useT("common");
  return (
    <div role="status" aria-busy="true" data-page-loading className="flex min-h-0 flex-1 items-center justify-center gap-2 text-caption text-muted-foreground">
      <Loader2 aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />
      <span>{t(($) => $.loading)}</span>
    </div>
  );
}
