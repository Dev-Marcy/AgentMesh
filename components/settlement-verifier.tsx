"use client";

import { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock3,
  HelpCircle,
  Loader2,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type {
  SettlementVerification,
  VerificationCheck,
  VerificationStatus,
} from "@/lib/stellar/verify";

const STATUS_META: Record<
  VerificationStatus,
  {
    label: string;
    variant: "success" | "danger" | "warning" | "default";
    Icon: React.ComponentType<{ className?: string }>;
    iconClass: string;
  }
> = {
  verified: { label: "Verified", variant: "success", Icon: ShieldCheck, iconClass: "text-success" },
  mismatched: { label: "Mismatched", variant: "danger", Icon: XCircle, iconClass: "text-danger" },
  pending: { label: "Pending", variant: "warning", Icon: Clock3, iconClass: "text-warning" },
  unavailable: {
    label: "Unavailable",
    variant: "default",
    Icon: AlertTriangle,
    iconClass: "text-foreground-dim",
  },
};

const CHECK_ICON: Record<
  VerificationCheck["state"],
  { Icon: React.ComponentType<{ className?: string }>; className: string; label: string }
> = {
  pass: { Icon: CheckCircle2, className: "text-success", label: "passed" },
  fail: { Icon: XCircle, className: "text-danger", label: "failed" },
  unknown: { Icon: HelpCircle, className: "text-foreground-dim", label: "not recorded" },
};

export function SettlementVerifier({ taskId }: { taskId: string }) {
  const [verification, setVerification] = useState<SettlementVerification | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function verify() {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(`/api/tasks/${taskId}/verify`, { cache: "no-store" });
      const data = (await response.json()) as {
        verification?: SettlementVerification;
        error?: string;
      };
      if (!response.ok || !data.verification) {
        throw new Error(data.error ?? "The settlement verifier did not return a result.");
      }
      setVerification(data.verification);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Verification failed.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="rounded-lg border border-border bg-background/40 p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="font-mono text-[10px] uppercase tracking-wider text-foreground-dim">
            receipt verification
          </div>
          <p className="mt-1 text-xs text-foreground-muted">
            Read-only Horizon check of the payment and audit operations. No secret key is used.
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={verify}
          disabled={loading}
          aria-busy={loading}
        >
          {loading ? (
            <Loader2 aria-hidden="true" className="h-3.5 w-3.5 motion-safe:animate-spin" />
          ) : (
            <ShieldCheck aria-hidden="true" className="h-3.5 w-3.5" />
          )}
          {verification ? "Re-verify" : "Verify settlement"}
        </Button>
      </div>

      {error && (
        <div className="mt-3 rounded-md border border-danger/40 bg-danger/10 p-2 text-xs text-danger">
          {error}
        </div>
      )}

      {verification && <VerificationResult verification={verification} />}
    </div>
  );
}

function VerificationResult({ verification }: { verification: SettlementVerification }) {
  const meta = STATUS_META[verification.status];

  return (
    <div className="mt-3 space-y-3" role="status" aria-live="polite">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={meta.variant}>
          <meta.Icon className={cn("h-3 w-3", meta.iconClass)} />
          {meta.label}
        </Badge>
        <span className="text-xs text-foreground-muted">{verification.message}</span>
      </div>

      {verification.checks.length > 0 && (
        <ul className="space-y-1.5">
          {verification.checks.map((check) => (
            <VerificationRow key={check.id} check={check} />
          ))}
        </ul>
      )}
    </div>
  );
}

function VerificationRow({ check }: { check: VerificationCheck }) {
  const visual = CHECK_ICON[check.state];

  return (
    <li className="rounded-md border border-border/60 bg-card-elevated/40 px-2.5 py-2">
      <div className="flex items-start gap-2">
        <visual.Icon aria-hidden="true" className={cn("mt-0.5 h-3.5 w-3.5 shrink-0", visual.className)} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-foreground">{check.label}</span>
            <span className="font-mono text-[10px] uppercase tracking-wider text-foreground-dim">
              {visual.label}
            </span>
          </div>
          {(check.expected || check.actual) && (
            <div className="mt-1 space-y-0.5 font-mono text-[11px] text-foreground-muted">
              {check.expected && (
                <div className="break-all">
                  <span className="text-foreground-dim">expected </span>
                  {check.expected}
                </div>
              )}
              {check.actual && (
                <div className="break-all">
                  <span className="text-foreground-dim">actual </span>
                  {check.actual}
                </div>
              )}
            </div>
          )}
          {check.detail && (
            <p className="mt-1 text-[11px] text-foreground-dim">{check.detail}</p>
          )}
        </div>
      </div>
    </li>
  );
}
