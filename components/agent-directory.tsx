"use client";

import { useState } from "react";
import { AlertTriangle, FlaskConical, RefreshCw } from "lucide-react";
import { AgentCard } from "@/components/agent-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  failedOutcomes,
  fetchRetry,
  mergeRetry,
  type DiscoveryFailure,
  type RegistryDiscovery,
} from "@/lib/stellar/discovery";
import { cn } from "@/lib/utils";

const REASONS: Record<DiscoveryFailure, string> = {
  invalid_account:
    "This entry is not a valid Stellar public key. Correct STELLAR_AGENT_ACCOUNTS and restart the app.",
  not_found:
    "This account does not exist on Stellar Testnet. It may have been removed by a Testnet reset.",
  timeout: "Horizon did not respond in time.",
  unavailable: "Horizon could not return this account.",
};

export function AgentDirectory({ initial }: { initial: RegistryDiscovery }) {
  const [registry, setRegistry] = useState(initial);
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [retryErrors, setRetryErrors] = useState<ReadonlySet<string>>(new Set());

  const { agents, discovery } = registry;
  const failures = failedOutcomes(registry);
  const retryable = failures.flatMap(({ stellarAccount }) => stellarAccount ?? []);

  async function retry(account: string) {
    setPending((current) => new Set(current).add(account));
    setRetryErrors((current) => without(current, account));
    try {
      const result = await fetchRetry(account);
      setRegistry((current) => mergeRetry(current, account, result));
    } catch {
      setRetryErrors((current) => new Set(current).add(account));
    } finally {
      setPending((current) => without(current, account));
    }
  }

  return (
    <section aria-label="Agents">
      <div role="status" className="mb-5 flex flex-wrap items-center gap-2">
        {discovery.status === "demo" ? (
          <Badge variant="warning">Demo identities</Badge>
        ) : (
          <>
            <Badge variant={failures.length > 0 ? "warning" : "success"}>
              {agents.length}/{discovery.outcomes.length} accounts loaded
            </Badge>
            {agents.length > 0 && <Badge variant="stellar">Stellar-sourced</Badge>}
          </>
        )}
      </div>

      {discovery.status === "demo" && (
        <div className="mb-5 flex gap-3 rounded-xl border border-warning/40 bg-warning/10 p-4">
          <FlaskConical className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden />
          <p className="text-sm text-foreground-muted">
            No agent accounts are configured, so these are built-in examples, not
            agents read from Stellar Testnet. Run{" "}
            <code className="text-foreground">pnpm stellar:bootstrap</code> or set{" "}
            <code className="text-foreground">STELLAR_AGENT_ACCOUNTS</code>.
          </p>
        </div>
      )}

      {failures.length > 0 && (
        <div className="mb-5 rounded-xl border border-warning/40 bg-warning/10 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="flex items-center gap-2 text-sm font-medium">
              <AlertTriangle className="h-4 w-4 text-warning" aria-hidden />
              {discovery.status === "failed"
                ? "No configured agent could be loaded"
                : "Some configured agents could not be loaded"}
            </h2>
            {retryable.length > 1 && (
              <Button
                size="sm"
                variant="outline"
                disabled={pending.size > 0}
                onClick={() => retryable.forEach((account) => void retry(account))}
              >
                Retry all
              </Button>
            )}
          </div>
          <ul className="mt-3 divide-y divide-border">
            {failures.map(({ position, stellarAccount, reason }) => {
              const busy = stellarAccount !== null && pending.has(stellarAccount);
              return (
                <li
                  key={position}
                  className="flex flex-col gap-3 py-3 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <div className="break-all font-mono text-xs text-foreground">
                      {stellarAccount ?? `Configured entry ${position}`}
                    </div>
                    <p className="mt-1 text-xs text-foreground-muted">{REASONS[reason]}</p>
                    {stellarAccount !== null && retryErrors.has(stellarAccount) && (
                      <p role="alert" className="mt-1 text-xs text-danger">
                        The retry did not complete. Check your connection and try again.
                      </p>
                    )}
                  </div>
                  {stellarAccount !== null && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="shrink-0 self-start"
                      disabled={busy}
                      aria-label={`Retry ${stellarAccount}`}
                      onClick={() => void retry(stellarAccount)}
                    >
                      <RefreshCw
                        className={cn("h-3.5 w-3.5", busy && "animate-spin")}
                        aria-hidden
                      />
                      {busy ? "Retrying…" : "Retry"}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {agents.length > 0 && (
        <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-3">
          {agents.map((agent) => (
            <AgentCard key={agent.stellarAccount} agent={agent} />
          ))}
        </div>
      )}
    </section>
  );
}

function without(set: ReadonlySet<string>, value: string): ReadonlySet<string> {
  return new Set([...set].filter((item) => item !== value));
}
