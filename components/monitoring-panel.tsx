"use client";

import { useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Loader2,
  RefreshCw,
  Wallet,
  XCircle,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input, Label } from "@/components/ui/input";
import { AGENT_MESH } from "@/lib/constants";
import { cn, formatTimestamp, shorten } from "@/lib/utils";
import { isValidStellarPublicKey } from "@/lib/stellar/validation";
import type {
  ActivityCursors,
  ActivityDirection,
  NormalizedActivity,
} from "@/lib/stellar/activity";

type MonitoringResponse = {
  account?: string;
  items?: NormalizedActivity[];
  nextCursors?: ActivityCursors;
  pages?: number;
  truncated?: boolean;
};

type MonitoringError = {
  error?: string;
  message?: string;
  retryAfterSeconds?: number;
};

const DIRECTION_VISUAL: Record<
  ActivityDirection,
  {
    label: string;
    Icon: React.ComponentType<{ className?: string }>;
    className: string;
  }
> = {
  in: { label: "Received", Icon: ArrowDownLeft, className: "border-success/40 bg-success/10 text-success" },
  out: { label: "Sent", Icon: ArrowUpRight, className: "border-settlement/40 bg-settlement-soft text-settlement" },
  self: { label: "Self transfer", Icon: RefreshCw, className: "border-stellar/40 bg-stellar-soft text-stellar" },
  unknown: { label: "Activity", Icon: AlertTriangle, className: "border-border-strong bg-card text-foreground-muted" },
};

function formatMonitoringError(payload: MonitoringError, status: number): string {
  if (status === 429 || payload.error === "rate_limited") {
    const wait =
      payload.retryAfterSeconds !== undefined
        ? ` Try again in ${payload.retryAfterSeconds}s.`
        : "";
    return `${payload.message ?? "Horizon rate-limited this read."}${wait}`;
  }
  return (
    payload.message ??
    `Could not load Stellar Testnet account activity (HTTP ${status}).`
  );
}

export function MonitoringPanel() {
  const requestId = useRef(0);
  const [account, setAccount] = useState("");
  const [activeAccount, setActiveAccount] = useState<string | null>(null);
  const [items, setItems] = useState<NormalizedActivity[]>([]);
  const [nextCursors, setNextCursors] = useState<ActivityCursors>({});
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);

  async function loadActivity(
    accountValue: string,
    cursors?: ActivityCursors,
    append = false
  ) {
    const request = ++requestId.current;
    if (append) {
      setLoadingMore(true);
    } else {
      setLoading(true);
    }
    setError(null);

    try {
      const params = new URLSearchParams({ account: accountValue, source: "all" });
      if (cursors?.payments) params.set("paymentsCursor", cursors.payments);
      if (cursors?.effects) params.set("effectsCursor", cursors.effects);

      const response = await fetch(`/api/monitoring?${params.toString()}`, {
        cache: "no-store",
      });
      const payload = (await response.json().catch(() => ({}))) as MonitoringResponse &
        MonitoringError;
      if (request !== requestId.current) return;

      if (!response.ok) {
        throw new Error(formatMonitoringError(payload, response.status));
      }

      const incoming = payload.items ?? [];
      setItems((current) => {
        if (!append) return incoming;
        const seen = new Set(current.map((item) => `${item.source}:${item.id}`));
        return [
          ...current,
          ...incoming.filter((item) => !seen.has(`${item.source}:${item.id}`)),
        ];
      });
      setNextCursors(payload.nextCursors ?? {});
      setActiveAccount(payload.account ?? accountValue);
      setLastUpdated(new Date().toISOString());
    } catch (err) {
      if (request !== requestId.current) return;
      setError(
        err instanceof Error
          ? err.message
          : "Could not load Stellar Testnet account activity."
      );
      if (!append) {
        setItems([]);
        setNextCursors({});
      }
    } finally {
      if (request === requestId.current) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    const trimmed = account.trim();
    if (!trimmed) {
      setValidationError("Enter a Stellar Testnet public key.");
      return;
    }
    if (!isValidStellarPublicKey(trimmed)) {
      setValidationError("Enter a valid Stellar public key that starts with G.");
      return;
    }
    setValidationError(null);
    setActiveAccount(trimmed);
    setItems([]);
    setNextCursors({});
    setLastUpdated(null);
    void loadActivity(trimmed);
  }

  function handleRefresh() {
    if (!activeAccount) return;
    void loadActivity(activeAccount);
  }

  function handleLoadMore() {
    if (!activeAccount || Object.keys(nextCursors).length === 0) return;
    void loadActivity(activeAccount, nextCursors, true);
  }

  const hasMore = Object.keys(nextCursors).length > 0;

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Wallet className="h-4 w-4 text-stellar" />
            Testnet account activity
          </CardTitle>
          <CardDescription>
            Read-only Stellar Testnet Horizon reads of account payments and
            effects. Account reads are public and independent of the executor.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="monitoring-account">Stellar public key</Label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input
                  id="monitoring-account"
                  value={account}
                  onChange={(event) => {
                    setAccount(event.target.value);
                    if (validationError) setValidationError(null);
                  }}
                  placeholder="G..."
                  spellCheck={false}
                  autoComplete="off"
                  className="font-mono"
                  disabled={loading}
                />
                <div className="flex shrink-0 gap-2">
                  <Button type="submit" variant="primary" disabled={loading}>
                    {loading ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Wallet className="h-4 w-4" />
                    )}
                    {loading ? "Loading…" : "Load activity"}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={handleRefresh}
                    disabled={loading || !activeAccount}
                  >
                    <RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} />
                    Refresh
                  </Button>
                </div>
              </div>
              {validationError && (
                <p className="text-xs text-danger">{validationError}</p>
              )}
            </div>
          </form>
        </CardContent>
      </Card>

      {loading && items.length === 0 && (
        <Card className="border-dashed">
          <CardContent className="flex items-center gap-3 px-5 py-10 text-sm text-foreground-muted">
            <Loader2 className="h-4 w-4 animate-spin text-stellar" />
            Reading payments and effects from Stellar Testnet Horizon…
          </CardContent>
        </Card>
      )}

      {!loading && error && items.length === 0 && (
        <Card className="border-danger/40">
          <CardContent className="flex flex-col gap-3 px-5 py-8">
            <div className="flex items-center gap-2 text-sm font-medium text-danger">
              <XCircle className="h-4 w-4" />
              Account activity unavailable
            </div>
            <p className="text-xs text-foreground-muted">{error}</p>
            {activeAccount && (
              <div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleRefresh}
                  disabled={loading}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Try again
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {!loading &&
        !error &&
        activeAccount &&
        items.length === 0 && (
          <Card className="border-dashed">
            <CardContent className="px-5 py-10 text-center font-mono text-xs text-foreground-dim">
              No payments or effects found for {shorten(activeAccount, 8, 6)} on Stellar
              Testnet.
            </CardContent>
          </Card>
        )}

      {items.length > 0 && (
        <Card>
          <CardHeader className="flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <CardTitle className="flex items-center gap-2 text-sm">
                <span className="text-stellar">●</span>
                {items.length} activity record{items.length === 1 ? "" : "s"}
              </CardTitle>
              {lastUpdated && (
                <CardDescription className="font-mono text-[11px]">
                  updated {formatTimestamp(lastUpdated)}
                </CardDescription>
              )}
            </div>
            <div className="flex items-center gap-2">
              <Badge variant="stellar">stellar-testnet</Badge>
              <Badge variant="outline">read-only</Badge>
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            {error && (
              <div className="rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">
                {error}
              </div>
            )}
            <ul className="space-y-2">
              {items.map((item) => (
                <ActivityRow key={`${item.source}:${item.id}`} item={item} />
              ))}
            </ul>
            {hasMore && (
              <div className="pt-2 text-center">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleLoadMore}
                  disabled={loadingMore}
                >
                  {loadingMore ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  {loadingMore ? "Loading more…" : "Load more"}
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function ActivityRow({ item }: { item: NormalizedActivity }) {
  const visual = DIRECTION_VISUAL[item.direction];

  return (
    <li className="flex items-start gap-3 rounded-lg border border-border bg-card-elevated/40 p-3">
      <div
        className={cn(
          "mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md border",
          visual.className
        )}
      >
        <visual.Icon className="h-4 w-4" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-xs font-medium text-foreground">
            {visual.label}
          </span>
          {item.amount && item.asset && (
            <span className="font-mono text-xs text-foreground">
              {item.amount} {item.asset.code}
            </span>
          )}
          {item.asset?.issuer && (
            <span
              className="font-mono text-[10px] text-foreground-dim"
              title={item.asset.issuer}
            >
              issuer {shorten(item.asset.issuer, 6, 4)}
            </span>
          )}
          <Badge variant="outline" className="text-[9px]">
            {item.source}
          </Badge>
          {!item.known && (
            <Badge variant="warning" className="text-[9px]">
              unrecognized
            </Badge>
          )}
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[10px] text-foreground-dim">
          <span>{item.recordType}</span>
          {item.counterparty && (
            <span title={item.counterparty}>
              counterparty {shorten(item.counterparty, 6, 4)}
            </span>
          )}
          {item.createdAt && <span>{formatTimestamp(item.createdAt)}</span>}
          {item.transactionHash && (
            <a
              href={`${AGENT_MESH.explorer}/tx/${item.transactionHash}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-settlement hover:underline"
            >
              tx {shorten(item.transactionHash, 8, 6)}
              <ArrowUpRight className="h-3 w-3" />
            </a>
          )}
        </div>
        {!item.known && (
          <details className="mt-2">
            <summary className="cursor-pointer font-mono text-[10px] text-foreground-dim">
              raw record
            </summary>
            <pre className="mt-1 max-h-40 overflow-auto rounded border border-border bg-background/60 p-2 font-mono text-[10px] text-foreground-muted">
              {JSON.stringify(item.raw, null, 2)}
            </pre>
          </details>
        )}
      </div>
    </li>
  );
}
