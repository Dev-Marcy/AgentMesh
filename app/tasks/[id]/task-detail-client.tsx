"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import {
  ArrowLeft,
  BadgeCheck,
  Cpu,
  ExternalLink,
  Loader2,
  Orbit,
  Network,
  Sparkles,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { CoordinationTimeline } from "@/components/coordination-timeline";
import { DurationBreakdown } from "@/components/duration-breakdown";
import { ExecutionPanel } from "@/components/execution-panel";
import { TopologyWidget } from "@/components/topology-widget";
import { cn, relativeTime } from "@/lib/utils";
import { AGENT_MESH } from "@/lib/constants";
import { collectTraces } from "@/lib/tracing/trace";
import type {
  CoordinationEvent,
  ExecutionResult,
  Task,
  TopologySnapshot,
} from "@/lib/types";

function Metric({
  label,
  value,
  color,
}: {
  label: string;
  value: string;
  color: string;
}) {
  return (
    <div className="rounded-lg border border-border bg-card p-3">
      <div className="font-mono text-[10px] uppercase tracking-wider text-foreground-dim">
        {label}
      </div>
      <div className={cn("mt-1 font-mono text-sm font-semibold", color)}>
        {value}
      </div>
    </div>
  );
}

const STATUS_BADGE: Record<
  Task["status"],
  { label: string; variant: "info" | "stellar" | "gensyn" | "warning" | "success" | "danger" }
> = {
  submitted: { label: "Submitted", variant: "info" },
  discovering: { label: "Discovering agents", variant: "stellar" },
  coordinating: { label: "Agents coordinating", variant: "gensyn" },
  "execution-pending": { label: "Execution pending", variant: "warning" },
  "execution-complete": { label: "Complete", variant: "success" },
  failed: { label: "Failed", variant: "danger" },
};

function getProgressMessage(task: Task, events: CoordinationEvent[]) {
  switch (task.status) {
    case "submitted":
      return "Starting the workflow…";
    case "discovering":
      return "Discovering agents on Stellar Testnet…";
    case "coordinating": {
      const latestEvent = events[events.length - 1];
      if (task.riskDecision === "approved") return "Preparing the Stellar transaction…";
      if (task.riskDecision === "rejected") return "Finalizing the risk decision…";
      if (latestEvent?.skill === "score_risk") return "Evaluating risk…";
      if (latestEvent?.skill === "analyze_token") {
        return latestEvent.type === "skill.responded"
          ? "Preparing the risk assessment…"
          : "Analyzing the task…";
      }
      return "Coordinating agents…";
    }
    case "execution-pending":
      return "Waiting for Stellar Testnet confirmation…";
    default:
      return null;
  }
}

export function TaskDetailClient({
  task: initialTask,
  events: initialEvents,
  execution: initialExecution,
}: {
  task: Task;
  events: CoordinationEvent[];
  execution: ExecutionResult | null;
}) {
  const [live, setLive] = useState({ task: initialTask, events: initialEvents, execution: initialExecution });
  const [topology, setTopology] = useState<TopologySnapshot | null>(null);
  // Polling takes over when its event history catches up to the stream.
  const snapshot = live.events.length > initialEvents.length
    ? live
    : { task: initialTask, events: initialEvents, execution: initialExecution };
  const { task, events, execution } = snapshot;
  const progressMessage = getProgressMessage(task, events);
  const isRunning = progressMessage !== null;
  const traces = useMemo(() => collectTraces(events), [events]);

  /* SSE subscription for real-time coordination events */
  useEffect(() => {
    if (!isRunning) return;

    const es = new EventSource(`/api/stream/${task.id}`);

    es.onmessage = (e) => {
      try {
        const event: CoordinationEvent = JSON.parse(e.data);
        setLive((previous) => {
          if (previous.events.some((entry) => entry.id === event.id)) return previous;

          const next = { ...previous.task, updatedAt: event.timestamp };
          let nextExecution = previous.execution;
          if (event.type === "discovery.completed" && next.status === "submitted")
            next.status = "discovering";
          if (
            event.type === "skill.invoked" &&
            (next.status === "submitted" || next.status === "discovering")
          )
            next.status = "coordinating";
          if (event.type === "skill.responded" && event.skill === "score_risk" && event.data) {
            const d = event.data as Record<string, unknown>;
            if (d.risk_score !== undefined) next.riskScore = d.risk_score as number;
            if (d.decision === "approved" || d.decision === "rejected") next.riskDecision = d.decision;
            if (d.rationale) next.finalSummary = d.rationale as string;
          }
          if (event.type === "execution.requested")
            next.status = "execution-pending";
          if (event.type === "execution.confirmed") {
            next.status = "execution-complete";
            const d = event.data as Record<string, unknown> | undefined;
            if (d?.txHash) next.executionTxHash = d.txHash as string;
            if (d?.ledger) next.executionLedger = d.ledger as number;
            nextExecution = {
              taskId: task.id,
              operationId: (d?.operationId as string) ?? "stellar-payment",
              txHash: d?.txHash as string | undefined,
              ledger: d?.ledger as number | undefined,
              feeCharged: d?.feeCharged as string | undefined,
              status: "succeeded",
              logs: (d?.logs as string[]) ?? [],
              chain: "stellar-testnet",
              startedAt: event.timestamp,
            };
          }
          if (event.type === "task.completed") {
            next.status = "execution-complete";
            const d = event.data as Record<string, unknown> | undefined;
            if (d?.auditKey) next.auditKey = d.auditKey as string;
          }
          if (event.type === "audit.recorded") {
            next.auditKey = event.payloadPreview?.split(" ")[0];
          }
          if (event.type === "execution.failed") next.status = "failed";
          if (
            event.fromAgent &&
            !next.participants.includes(event.fromAgent)
          ) {
            next.participants = [...next.participants, event.fromAgent];
          }
          return { task: next, events: [...previous.events, event], execution: nextExecution };
        });
      } catch {
        /* ignore malformed messages */
      }
    };

    return () => es.close();
  }, [task.id, isRunning]);

  /* Poll AXL topology every 5s */
  useEffect(() => {
    async function fetchTopology() {
      try {
        const res = await fetch("/api/topology");
        if (!res.ok) return;
        const data = await res.json();
        setTopology(data.topology ?? null);
      } catch {
        /* ignore */
      }
    }
    fetchTopology();
    const t = setInterval(fetchTopology, 5000);
    return () => clearInterval(t);
  }, []);

  const statusMeta = STATUS_BADGE[task.status];
  const isComplete = task.status === "execution-complete";

  return (
    <div className="mx-auto w-full max-w-7xl px-6 py-8">
      {/* Breadcrumb + status */}
      <motion.div
        className="mb-6 flex flex-wrap items-center gap-3"
        initial={{ opacity: 0, y: -8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35 }}
      >
        <Button asChild variant="ghost" size="sm">
          <Link href="/dashboard">
            <ArrowLeft className="h-4 w-4" />
            Dashboard
          </Link>
        </Button>
        <Separator orientation="vertical" className="h-4" />
        <span className="font-mono text-xs text-foreground-dim">{task.id}</span>
        <Badge variant={statusMeta.variant}>{statusMeta.label}</Badge>
        <span className="ml-auto font-mono text-xs text-foreground-dim">
          {relativeTime(task.createdAt)}
        </span>
      </motion.div>

      {/* Title */}
      <motion.div
        className="mb-8"
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4, delay: 0.05 }}
      >
        <h1 className="text-xl font-bold tracking-tight">{task.title}</h1>
        {task.prompt && (
          <p className="mt-2 max-w-3xl text-sm text-foreground-muted leading-relaxed">
            {task.prompt}
          </p>
        )}
      </motion.div>

      {/* Protocol breadcrumb */}
      <motion.div
        className="mb-8 flex flex-wrap items-center gap-2"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ delay: 0.1 }}
      >
        {[
          { icon: Orbit, label: "Stellar discovery", color: "text-stellar", bg: "bg-stellar-soft", border: "border-stellar/30" },
          { icon: Network, label: "AXL coordination", color: "text-gensyn", bg: "bg-gensyn-soft", border: "border-gensyn/30" },
          { icon: Sparkles, label: "Stellar settlement", color: "text-settlement", bg: "bg-settlement-soft", border: "border-settlement/30" },
        ].map(({ icon: Icon, label, color, bg, border }) => (
          <span
            key={label}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 font-mono text-[11px]",
              bg,
              border,
              color
            )}
          >
            <Icon className="h-3 w-3" />
            {label}
          </span>
        ))}
      </motion.div>

      {/* Main grid */}
      <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
        {/* Left: coordination timeline */}
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, delay: 0.1 }}
        >
          <div className="mb-4 flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-sm font-semibold">
              <Network className="h-4 w-4 text-gensyn" />
              Coordination timeline
            </h2>
            <Badge variant="gensyn" className="font-mono text-[10px]">
              {events.length} events
            </Badge>
          </div>
          {progressMessage && (
            <div
              role="status"
              className="mb-3 flex items-center gap-3 rounded-lg border border-gensyn/30 bg-gensyn-soft px-3 py-2.5 text-sm font-medium text-foreground"
            >
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-background/50 text-gensyn">
                <Loader2 aria-hidden="true" className="h-4 w-4 motion-safe:animate-spin" />
              </span>
              {progressMessage}
            </div>
          )}
          <CoordinationTimeline events={events} />
        </motion.div>

        {/* Right: execution + topology + participants */}
        <div className="space-y-5">
          <motion.div
            initial={{ opacity: 0, x: 16 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: 0.45, delay: 0.12 }}
          >
            <DurationBreakdown traces={traces} />
          </motion.div>

          <motion.div
            initial={{ opacity: 0, x: 16 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: 0.45, delay: 0.15 }}
          >
            <ExecutionPanel execution={execution} taskStatus={task.status} />
          </motion.div>

          <motion.div
            initial={{ opacity: 0, x: 16 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: 0.45, delay: 0.2 }}
          >
            <TopologyWidget snapshot={topology} />
          </motion.div>

          {task.participants.length > 0 && (
            <motion.div
              initial={{ opacity: 0, x: 16 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.45, delay: 0.25 }}
            >
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-sm">
                    <Cpu className="h-4 w-4 text-stellar" />
                    Participating agents
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-2">
                  {task.participants.map((agent) => (
                    <div
                      key={agent}
                      className="flex items-center gap-2 rounded-md border border-border bg-card-elevated px-3 py-2"
                    >
                      <BadgeCheck className="h-3.5 w-3.5 shrink-0 text-success" />
                      <span className="font-mono text-xs text-foreground">{agent}</span>
                    </div>
                  ))}
                </CardContent>
              </Card>
            </motion.div>
          )}
        </div>
      </div>

      {/* Final result / audit subname */}
      {isComplete && (
        <motion.div
          className="mt-8"
          initial={{ opacity: 0, y: 24 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, delay: 0.1 }}
        >
          <Separator className="mb-8" />
          <div className="rounded-2xl border border-success/30 bg-success/5 p-8">
            <div className="mb-4 flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-full border border-success/40 bg-success/10">
                <BadgeCheck className="h-5 w-5 text-success" />
              </div>
              <div>
                <div className="font-mono text-xs uppercase tracking-wider text-success">
                  Task complete
                </div>
                <h3 className="font-semibold text-foreground">{task.title}</h3>
              </div>
            </div>

            {task.finalSummary && (
              <p className="mb-6 text-sm leading-relaxed text-foreground-muted max-w-2xl">
                {task.finalSummary}
              </p>
            )}

            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {task.riskScore !== undefined && (
                <Metric label="risk score" value={`${task.riskScore} / 10`} color="text-gensyn" />
              )}
              {task.riskDecision && (
                <Metric
                  label="decision"
                  value={task.riskDecision}
                  color={task.riskDecision === "approved" ? "text-success" : "text-danger"}
                />
              )}
              {task.participants.length > 0 && (
                <Metric label="agents" value={`${task.participants.length} participated`} color="text-stellar" />
              )}
              {execution?.txHash && (
                <Metric label="tx" value={execution.txHash.slice(0, 12) + "…"} color="text-settlement" />
              )}
            </div>

            {task.auditKey && task.executionTxHash && (
              <div className="mt-6 rounded-xl border border-stellar/40 bg-stellar-soft/40 p-4">
                <div className="flex items-center gap-2 mb-2">
                  <Sparkles className="h-4 w-4 text-stellar" />
                  <span className="font-mono text-xs uppercase tracking-wider text-stellar">
                    Audit data recorded
                  </span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <code className="font-mono text-sm text-foreground">
                    {task.auditKey}
                  </code>
                  <a
                    href={`${AGENT_MESH.explorer}/tx/${task.executionTxHash}`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 text-xs text-stellar hover:underline"
                  >
                    View on Stellar Expert
                    <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
                <p className="mt-2 text-xs text-foreground-muted">
                  The same atomic transaction carries the XLM payment and a
                  SHA-256 audit digest over participants, decision, score, and timestamp.
                </p>
              </div>
            )}
          </div>
        </motion.div>
      )}
    </div>
  );
}
