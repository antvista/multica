"use client";

import { Loader2 } from "@multica/ui/icons";
import { useT } from "../i18n";

export function LoadingIndicator() {
  const { t } = useT("common");
  return (
    <div role="status" className="flex items-center justify-center gap-2 p-4 text-caption text-muted-foreground">
      <Loader2 aria-hidden="true" className="size-4 motion-safe:animate-spin" />
      <span>{t(($) => $.loading)}</span>
    </div>
  );
}
