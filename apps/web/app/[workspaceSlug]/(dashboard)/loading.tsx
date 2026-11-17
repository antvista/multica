import { Skeleton } from "@multica/ui/components/ui/skeleton";

export default function Loading() {
  return (
    <div aria-busy="true" className="flex min-h-0 flex-1 flex-col gap-6 overflow-hidden p-6">
      <div className="flex items-center justify-between gap-4">
        <Skeleton className="h-6 w-40 motion-reduce:animate-none" />
        <Skeleton className="h-8 w-24 motion-reduce:animate-none" />
      </div>
      <Skeleton className="h-9 w-full max-w-md motion-reduce:animate-none" />
      <div className="flex flex-col gap-3">
        {Array.from({ length: 6 }, (_, index) => (
          <Skeleton key={index} className="h-12 w-full motion-reduce:animate-none" />
        ))}
      </div>
    </div>
  );
}
