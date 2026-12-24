"use client";

import {
  CheckCircle2,
  CircleDot,
  Clock,
  XCircle,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  buildDurationBreakdown,
  formatDuration,
  type StageDuration,
  type TraceRecord,
} from "@/lib/tracing/trace";
import { cn } from "@/lib/utils";

const OUTCOME_META: Record<
  StageDuration["lastOutcome"],
  { label: string; variant: "success" | "danger" | "warning" | "info"; Icon: typeof CheckCircle2 }
> = {
  succeeded: { label: "succeeded", variant: "success", Icon: CheckCircle2 },
  failed: { label: "failed", variant: "danger", Icon: XCircle },
  rejected: { label: "rejected", variant: "warning", Icon: XCircle },
  incomplete: { label: "incomplete", variant: "warning", Icon: CircleDot },
  started: { label: "running", variant: "info", Icon: CircleDot },
};

export function DurationBreakdown({ traces }: { traces: TraceRecord[] }) {
  const breakdown = buildDurationBreakdown(traces);
  if (breakdown.stages.length === 0) return null;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-sm">
          <Clock className="h-4 w-4 text-gensyn" />
          Stage timings
          <Badge variant="outline" className="ml-auto normal-case tracking-normal">
            {formatDuration(breakdown.totalElapsedMs)}
          </Badge>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-2.5">
        {breakdown.stages.map((stage) => {
          const meta = OUTCOME_META[stage.lastOutcome];
          return (
            <div
              key={stage.stage}
              className="rounded-lg border border-border bg-card-elevated px-3 py-2"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 font-mono text-xs text-foreground">
                  <meta.Icon
                    aria-hidden="true"
                    className={cn(
                      "h-3.5 w-3.5",
                      meta.variant === "success" && "text-success",
                      meta.variant === "danger" && "text-danger",
                      meta.variant === "warning" && "text-warning",
                      meta.variant === "info" && "text-info"
                    )}
                  />
                  {stage.stage}
                </span>
                <span className="font-mono text-xs text-foreground-muted">
                  {stage.completed > 0
                    ? formatDuration(stage.totalElapsedMs)
                    : "—"}
                </span>
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <Badge variant={meta.variant} className="text-[10px]">
                  {meta.label}
                </Badge>
                {stage.attempts > 1 && (
                  <span className="font-mono text-[10px] text-foreground-dim">
                    {stage.attempts} attempts
                  </span>
                )}
                {stage.incomplete && (
                  <span className="font-mono text-[10px] text-warning">
                    no end event
                  </span>
                )}
                {stage.failed && stage.lastOutcome !== "failed" && (
                  <span className="font-mono text-[10px] text-danger">
                    earlier failure
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}
