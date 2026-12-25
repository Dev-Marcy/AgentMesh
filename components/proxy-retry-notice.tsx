import { Button } from "@/components/ui/button";

export function ProxyRetryNotice({
  onRetry,
  message = "The backend may be waking up or temporarily unavailable. Please try again shortly.",
}: {
  onRetry: () => void;
  message?: string;
}) {
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warning/30 bg-warning/5 px-4 py-3 text-sm">
      <p className="text-foreground-muted">{message}</p>
      <Button type="button" size="sm" variant="outline" onClick={onRetry}>
        Retry now
      </Button>
    </div>
  );
}
