"use client";

import { PageLoadError } from "@/components/page-load-error";

export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <div className="flex h-full"><PageLoadError onRetry={reset} /></div>;
}
