"use client";

import { PageLoadError } from "@/components/page-load-error";

export default function DashboardError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <PageLoadError onRetry={reset} />;
}
