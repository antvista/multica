"use client";

import { Suspense, type ReactNode } from "react";
import { ErrorBoundary } from "@multica/ui/components/common/error-boundary";
import { Button } from "@multica/ui/components/ui/button";
import { useT } from "../i18n";

export function LazyContentBoundary({
  children,
  fallback,
  errorFallback,
  onClose,
  visible = true,
}: {
  children: ReactNode;
  fallback: ReactNode;
  errorFallback?: ReactNode;
  onClose: () => void;
  visible?: boolean;
}) {
  return (
    <ErrorBoundary fallback={() => visible ? (errorFallback ?? <ChunkLoadError onClose={onClose} />) : null}>
      <Suspense fallback={fallback}>{children}</Suspense>
    </ErrorBoundary>
  );
}

function ChunkLoadError({ onClose }: { onClose: () => void }) {
  const { t } = useT("ui");
  const { t: tCommon } = useT("common");
  return (
    <div role="alert" className="absolute bottom-6 right-6 z-50 flex flex-col gap-3 rounded-lg bg-popover p-4 text-body shadow-lg">
      <p>{t(($) => $.error_boundary.title)}</p>
      <div className="flex gap-2">
        <Button variant="outline" size="sm" onClick={onClose}>{tCommon(($) => $.cancel)}</Button>
        <Button size="sm" onClick={() => window.location.reload()}>{t(($) => $.error_boundary.try_again)}</Button>
      </div>
    </div>
  );
}
