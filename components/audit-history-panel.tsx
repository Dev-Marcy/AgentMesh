"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  Filter,
  Loader2,
  RefreshCw,
  Search,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AGENT_MESH } from "@/lib/constants";
import { cn, relativeTime, shorten } from "@/lib/utils";
import type { AuditHistoryGroup, AuditHistoryPage } from "@/lib/stellar/audit-history";

type ViewState = "loading" | "ok" | "empty" | "unavailable" | "unconfigured";

type PageResponse = AuditHistoryPage & { error?: string };
type PageResult = { ok: boolean; data: PageResponse };

const NAMESPACE_VARIANT: Record<
  string,
  "default" | "stellar" | "gensyn" | "settlement" | "warning"
> = {
  sha256: "stellar",
  risk: "gensyn",
  agents: "settlement",
  unknown: "warning",
};

export function AuditHistoryPanel() {
  const [query, setQuery] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [groups, setGroups] = useState<AuditHistoryGroup[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [state, setState] = useState<ViewState>("loading");
  const [message, setMessage] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const requestId = useRef(0);

  const requestPage = useCallback(
    async (cursor: string | null, auditKey: string): Promise<PageResult> => {
      const params = new URLSearchParams();
      if (cursor) params.set("cursor", cursor);
      if (auditKey) params.set("auditKey", auditKey);

      const response = await fetch(`/api/audit?${params.toString()}`, { cache: "no-store" });
      const data = (await response.json()) as PageResponse;
      return { ok: response.ok, data };
    },
    []
  );

  const applyPage = useCallback((result: PageResult, append: boolean) => {
    const { ok, data } = result;

    if (data.error) {
      setState("unconfigured");
      setGroups([]);
      setNextCursor(null);
      setMessage(data.message ?? "The audit browser is not configured.");
      return;
    }
    if (!ok || data.state === "unavailable") {
      setState("unavailable");
      if (!append) {
        setGroups([]);
        setNextCursor(null);
      }
      setMessage(data.message ?? "Horizon is temporarily unavailable.");
      return;
    }

    setGroups((previous) =>
      append ? mergeGroups(previous, data.groups ?? []) : data.groups ?? []
    );
    setNextCursor(data.nextCursor ?? null);
    setState(data.state === "ok" ? "ok" : "empty");
    setMessage(data.message ?? null);
  }, []);

  const markUnavailable = useCallback((append: boolean) => {
    setState("unavailable");
    if (!append) {
      setGroups([]);
      setNextCursor(null);
    }
    setMessage("The audit service is unreachable. Try again.");
  }, []);

  useEffect(() => {
    const id = ++requestId.current;
    let active = true;

    requestPage(null, appliedQuery)
      .then((result) => {
        if (active && id === requestId.current) applyPage(result, false);
      })
      .catch(() => {
        if (active && id === requestId.current) markUnavailable(false);
      });

    return () => {
      active = false;
    };
  }, [appliedQuery, reloadKey, requestPage, applyPage, markUnavailable]);

  function resetAndReload(auditKey: string) {
    setAppliedQuery(auditKey);
    setState("loading");
    setMessage(null);
    setGroups([]);
    setNextCursor(null);
    setReloadKey((key) => key + 1);
  }

  async function loadMore() {
    if (!nextCursor) return;
    const id = ++requestId.current;
    setLoadingMore(true);
    try {
      const result = await requestPage(nextCursor, appliedQuery);
      if (id === requestId.current) applyPage(result, true);
    } catch {
      if (id === requestId.current) markUnavailable(true);
    } finally {
      if (id === requestId.current) setLoadingMore(false);
    }
  }

  return (
    <div className="space-y-5">
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          resetAndReload(query.trim());
        }}
      >
        <div className="min-w-56 flex-1">
          <label
            htmlFor="audit-key"
            className="font-mono text-[10px] uppercase tracking-wider text-foreground-dim"
          >
            filter by audit key
          </label>
          <Input
            id="audit-key"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="audit.meridiansmok"
            className="mt-1"
          />
        </div>
        <Button type="submit" variant="outline">
          <Filter aria-hidden="true" className="h-4 w-4" />
          Apply
        </Button>
        {appliedQuery && (
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setQuery("");
              resetAndReload("");
            }}
          >
            Clear
          </Button>
        )}
      </form>

      {state === "loading" && (
        <div className="flex items-center justify-center rounded-xl border border-dashed border-border py-16">
          <div
            role="status"
            className="flex items-center gap-2 font-mono text-xs text-foreground-muted"
          >
            <Loader2 aria-hidden="true" className="h-4 w-4 motion-safe:animate-spin" />
            Reading executor operations from Horizon…
          </div>
        </div>
      )}

      {state === "unconfigured" && (
        <Notice
          tone="warning"
          icon={AlertTriangle}
          title="Executor account not configured"
          message={message ?? "Set STELLAR_EXECUTOR_ACCOUNT to a public Testnet G-address."}
        />
      )}

      {state === "unavailable" && (
        <Notice
          tone="danger"
          icon={AlertTriangle}
          title="Horizon is temporarily unavailable"
          message={message ?? "The read-only audit view could not reach Stellar Testnet."}
          action={
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => resetAndReload(appliedQuery)}
            >
              <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
              Retry
            </Button>
          }
        />
      )}

      {state === "empty" && (
        <Notice
          tone="default"
          icon={Search}
          title={appliedQuery ? "No matching audit entries" : "No audit entries yet"}
          message={message ?? "No AgentMesh manageData writes were found for this account."}
        />
      )}

      {state === "ok" && (
        <div className="space-y-4">
          {groups.map((group) => (
            <AuditGroupCard key={group.transactionHash} group={group} />
          ))}
        </div>
      )}

      {nextCursor && state !== "loading" && (
        <div className="flex justify-center">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loadingMore}
            aria-busy={loadingMore}
            onClick={() => void loadMore()}
          >
            {loadingMore ? (
              <Loader2 aria-hidden="true" className="h-3.5 w-3.5 motion-safe:animate-spin" />
            ) : (
              <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
            )}
            Load older operations
          </Button>
        </div>
      )}
    </div>
  );
}

function AuditGroupCard({ group }: { group: AuditHistoryGroup }) {
  return (
    <article className="rounded-xl border border-border/60 bg-surface/40 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={group.complete ? "success" : "warning"}>
              {group.complete ? "complete" : "incomplete"}
            </Badge>
            <code className="font-mono text-xs text-foreground">
              {group.auditKey ?? "unknown audit key"}
            </code>
            {group.ledger !== null ? (
              <Badge variant="outline">ledger {group.ledger}</Badge>
            ) : (
              <Badge variant="warning">ledger unavailable</Badge>
            )}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-foreground-dim">
            {group.taskReference && <span>task {group.taskReference}</span>}
            {group.sourceAccount && <span>source {shorten(group.sourceAccount, 6, 6)}</span>}
            {group.memo && <span>memo {group.memo}</span>}
            {group.createdAt && <span>{relativeTime(group.createdAt)}</span>}
          </div>
        </div>
        <a
          href={`${AGENT_MESH.explorer}/tx/${group.transactionHash}`}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 font-mono text-xs text-settlement hover:underline"
        >
          {shorten(group.transactionHash, 8, 8)}
          <ArrowUpRight aria-hidden="true" className="h-3 w-3" />
        </a>
      </div>

      {group.issues.length > 0 && (
        <ul className="mt-3 space-y-1">
          {group.issues.map((issue) => (
            <li key={issue} className="flex items-start gap-1.5 text-[11px] text-warning">
              <AlertTriangle aria-hidden="true" className="mt-0.5 h-3 w-3 shrink-0" />
              {issue}
            </li>
          ))}
        </ul>
      )}

      <ul className="mt-3 divide-y divide-border/60 rounded-lg border border-border/60">
        {group.entries.map((entry) => (
          <li key={entry.operationId} className="flex flex-wrap items-center gap-2 px-3 py-2">
            <Badge variant={NAMESPACE_VARIANT[entry.namespace] ?? "default"}>
              {entry.namespace}
            </Badge>
            <code className="break-all font-mono text-[11px] text-foreground-muted">
              {entry.dataName}
            </code>
            <span
              className={cn(
                "ml-auto break-all font-mono text-[11px]",
                entry.deleted ? "text-danger" : "text-foreground-dim"
              )}
            >
              {entry.deleted ? "deleted" : entry.valuePreview ?? "no value"}
            </span>
          </li>
        ))}
      </ul>
    </article>
  );
}

function Notice({
  tone,
  icon: Icon,
  title,
  message,
  action,
}: {
  tone: "default" | "warning" | "danger";
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  message: string;
  action?: React.ReactNode;
}) {
  const toneClass = {
    default: "border-border bg-card-elevated/40 text-foreground-muted",
    warning: "border-warning/40 bg-warning/10 text-warning",
    danger: "border-danger/40 bg-danger/10 text-danger",
  }[tone];

  return (
    <div className={cn("rounded-xl border p-4", toneClass)}>
      <div className="flex flex-wrap items-start gap-2">
        <Icon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-foreground">{title}</div>
          <p className="mt-1 text-xs text-foreground-muted">{message}</p>
        </div>
        {action}
      </div>
    </div>
  );
}

function mergeGroups(
  previous: AuditHistoryGroup[],
  incoming: AuditHistoryGroup[]
): AuditHistoryGroup[] {
  const byTransaction = new Map(previous.map((group) => [group.transactionHash, group]));
  for (const group of incoming) byTransaction.set(group.transactionHash, group);
  return [...byTransaction.values()];
}
