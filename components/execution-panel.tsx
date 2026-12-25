"use client";

import { motion } from "framer-motion";
import {
  ArrowUpRight,
  CheckCircle2,
  Clock,
  Loader2,
  PauseCircle,
  XCircle,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/card";
import { SettlementVerifier } from "@/components/settlement-verifier";
import { cn, formatTimestamp, shorten } from "@/lib/utils";
import { AGENT_MESH } from "@/lib/constants";
import type { ExecutionResult, Task } from "@/lib/types";
import type { SettlementPauseState } from "@/lib/stellar/settlement-pause";

const STATUS_VISUAL: Record<
  ExecutionResult["status"],
  {
    label: string;
    Icon: React.ComponentType<{ className?: string }>;
    iconClass: string;
    badge: "warning" | "info" | "success" | "danger" | "default";
  }
> = {
  queued: { label: "Queued", Icon: Clock, iconClass: "text-warning", badge: "warning" },
  running: { label: "Executing", Icon: Loader2, iconClass: "text-info motion-safe:animate-spin", badge: "info" },
  succeeded: { label: "Confirmed", Icon: CheckCircle2, iconClass: "text-success", badge: "success" },
  failed: { label: "Failed", Icon: XCircle, iconClass: "text-danger", badge: "danger" },
  cancelled: { label: "Cancelled", Icon: XCircle, iconClass: "text-foreground-dim", badge: "default" },
};

const EXECUTION_PLACEHOLDER: Partial<Record<Task["status"], string>> = {
  "execution-pending": "Awaiting the Stellar Testnet transaction receipt.",
  "execution-complete": "Task completed without a Stellar transaction.",
  failed: "Task ended without a confirmed Stellar transaction.",
};

export function ExecutionPanel({
  execution,
  taskStatus,
  settlementPause,
}: {
  execution: ExecutionResult | null;
  taskStatus: Task["status"];
  settlementPause?: SettlementPauseState | null;
}) {
  const pauseBanner = settlementPause?.paused ? (
    <div
      role="status"
      className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 p-3 text-xs text-warning"
    >
      <PauseCircle className="mt-0.5 h-4 w-4 shrink-0" />
      <span>
        New settlements are paused ({settlementPause.source}):{" "}
        {settlementPause.reason}
      </span>
    </div>
  ) : null;

  if (!execution) {
    return (
      <Card className="border-dashed">
        <CardHeader>
          <div className="flex items-center justify-between gap-2">
            <CardTitle className="flex items-center gap-2">
              <span className="text-settlement">●</span>
              Execution
            </CardTitle>
            {settlementPause?.paused && (
              <Badge variant="warning">
                <PauseCircle className="h-3 w-3" />
                Paused
              </Badge>
            )}
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {pauseBanner}
          <div className="rounded-lg border border-dashed border-border bg-card-elevated/40 px-4 py-8 text-center font-mono text-xs text-foreground-dim">
            {EXECUTION_PLACEHOLDER[taskStatus] ?? "Waiting for the risk decision…"}
          </div>
        </CardContent>
      </Card>
    );
  }

  const visual = STATUS_VISUAL[execution.status];
  const explorerUrl = execution.txHash
    ? `${AGENT_MESH.explorer}/tx/${execution.txHash}`
    : null;

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.4 }}
    >
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <CardTitle className="flex items-center gap-2">
              <span className="text-settlement">●</span>
              Stellar Testnet execution
            </CardTitle>
            <div className="flex shrink-0 items-center gap-2">
              {settlementPause?.paused && (
                <Badge variant="warning">
                  <PauseCircle className="h-3 w-3" />
                  Paused
                </Badge>
              )}
              <Badge variant={visual.badge}>
                <visual.Icon className={cn("h-3 w-3", visual.iconClass)} />
                {visual.label}
              </Badge>
            </div>
          </div>
          <CardDescription className="font-mono text-xs">
            operation {execution.operationId}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {!execution.blockedReason && pauseBanner}
          {execution.blockedReason && (
            <div
              role="status"
              className="rounded-md border border-warning/40 bg-warning/10 p-3 text-xs text-warning"
            >
              Queued without signing: {execution.blockedReason}
            </div>
          )}
          <div className="grid grid-cols-2 gap-4 text-sm">
            <Field label="chain">
              <span className="font-mono">{execution.chain}</span>
            </Field>
            <Field label="started">
              <span className="font-mono">
                {formatTimestamp(execution.startedAt)}
              </span>
            </Field>
            {execution.txHash && (
              <Field label="tx hash" className="col-span-2">
                {explorerUrl ? (
                  <a
                    href={explorerUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 font-mono text-settlement hover:underline"
                  >
                    {shorten(execution.txHash, 10, 8)}
                    <ArrowUpRight className="h-3 w-3" />
                  </a>
                ) : (
                  <span className="font-mono">{shorten(execution.txHash, 10, 8)}</span>
                )}
              </Field>
            )}
            {execution.ledger !== undefined && (
              <Field label="ledger">
                <span className="font-mono">{execution.ledger}</span>
              </Field>
            )}
            {execution.feeCharged && (
              <Field label="fee charged">
                <span className="font-mono">{execution.feeCharged}</span>
              </Field>
            )}
          </div>

          {execution.txHash && <SettlementVerifier taskId={execution.taskId} />}

          {execution.logs.length > 0 && (
            <div>
              <div className="font-mono text-[10px] uppercase tracking-wider text-foreground-dim mb-2">
                logs
              </div>
              <div className="rounded-md border border-border bg-background/60 p-3 max-h-48 overflow-y-auto space-y-1 font-mono text-[11px] text-foreground-muted">
                {execution.logs.map((line, i) => (
                  <div key={i} className="leading-relaxed">
                    <span className="text-foreground-dim mr-2">
                      [{String(i + 1).padStart(2, "0")}]
                    </span>
                    {line}
                  </div>
                ))}
              </div>
            </div>
          )}

          {execution.errorMessage && (
            <div className="rounded-md border border-danger/40 bg-danger/10 p-3 text-xs text-danger">
              {execution.errorMessage}
            </div>
          )}
        </CardContent>
      </Card>
    </motion.div>
  );
}

function Field({
  label,
  children,
  className,
}: {
  label: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={className}>
      <div className="font-mono text-[10px] uppercase tracking-wider text-foreground-dim">
        {label}
      </div>
      <div className="mt-0.5">{children}</div>
    </div>
  );
}
