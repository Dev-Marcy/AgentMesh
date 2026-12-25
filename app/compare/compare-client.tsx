"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  ExternalLink,
  Loader2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { AGENT_MESH } from "@/lib/constants";
import { cn, relativeTime, shorten } from "@/lib/utils";
import {
  buildComparison,
  loadTaskRecord,
  type ComparisonCell,
  type ComparisonResult,
  type ComparisonRow,
  type LoadedTaskRecord,
} from "@/lib/compare";
import type { Task } from "@/lib/types";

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

const AVAILABILITY_LABEL: Record<
  Exclude<LoadedTaskRecord["status"], "ok">,
  string
> = {
  missing: "Missing",
  denied: "Denied",
  unavailable: "Unavailable",
};

type LoadState = {
  key: string;
  left: LoadedTaskRecord;
  right: LoadedTaskRecord;
  result: ComparisonResult;
};

export function CompareClient({
  leftId,
  rightId,
}: {
  leftId: string;
  rightId: string;
}) {
  const key = `${leftId}\u0000${rightId}`;
  const [state, setState] = useState<LoadState | null>(null);
  const [copied, setCopied] = useState(false);
  const current = state?.key === key ? state : null;
  const loading = Boolean(leftId && rightId) && current === null;

  useEffect(() => {
    if (!leftId || !rightId) return;
    let cancelled = false;

    Promise.all([loadTaskRecord(leftId), loadTaskRecord(rightId)]).then(
      ([left, right]) => {
        if (cancelled) return;
        setState({
          key,
          left,
          right,
          result: buildComparison(left, right),
        });
      }
    );

    return () => {
      cancelled = true;
    };
  }, [leftId, rightId, key]);

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  const bothSelected = Boolean(leftId && rightId);

  return (
    <div className="mx-auto w-full max-w-7xl px-6 py-8">
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <Button asChild variant="ghost" size="sm">
          <Link href="/tasks">
            <ArrowLeft className="h-4 w-4" />
            Tasks
          </Link>
        </Button>
        <Separator orientation="vertical" className="h-4" />
        <h1 className="text-lg font-semibold tracking-tight">Compare tasks</h1>
        <div className="ml-auto flex items-center gap-2">
          <span
            role="status"
            aria-live="polite"
            className="font-mono text-xs text-foreground-muted"
          >
            {copied ? "Link copied" : ""}
          </span>
          {bothSelected && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={copyLink}
            >
              Copy comparison link
            </Button>
          )}
        </div>
      </div>

      {!bothSelected ? (
        <Card className="border-dashed">
          <CardHeader>
            <CardTitle>Choose two tasks</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-foreground-muted">
              Open task history and select two tasks to compare their agent
              findings, risk decisions, outcomes, and Stellar Testnet receipts.
            </p>
            <Button asChild variant="primary" size="sm">
              <Link href="/tasks">Open task history</Link>
            </Button>
          </CardContent>
        </Card>
      ) : loading ? (
        <div className="flex min-h-[40vh] items-center justify-center">
          <div role="status" className="text-center space-y-3">
            <Loader2
              aria-hidden="true"
              className="mx-auto h-6 w-6 motion-safe:animate-spin text-foreground-muted"
            />
            <p className="text-sm text-foreground-muted">
              Loading task records…
            </p>
          </div>
        </div>
      ) : current ? (
        <>
          <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3">
            <p className="text-sm text-foreground-muted">
              <span className="font-medium text-foreground">
                {current.result.changedFields}
              </span>{" "}
              of {current.result.totalFields} aligned fields differ between the
              two tasks.
            </p>
            <p
              id="changed-legend"
              className="flex flex-wrap items-center gap-2 text-xs text-foreground-muted"
            >
              <Badge variant="warning">Changed</Badge>
              Rows marked Changed differ between the two tasks.
            </p>
          </div>

          <div className="mb-8 grid gap-4 md:grid-cols-2">
            <TaskHeader
              label="Task A"
              id={leftId}
              loaded={current.left}
            />
            <TaskHeader
              label="Task B"
              id={rightId}
              loaded={current.right}
            />
          </div>

          <div className="space-y-6">
            {current.result.stages.map((stage) => (
              <Card key={stage.key}>
                <CardHeader>
                  <CardTitle className="text-base">{stage.title}</CardTitle>
                  <p className="text-xs text-foreground-muted">
                    {stage.description}
                  </p>
                </CardHeader>
                <CardContent>
                  {(stage.noteLeft || stage.noteRight) && (
                    <div className="mb-4 grid gap-2 md:grid-cols-2">
                      {stage.noteLeft && (
                        <p className="rounded-md border border-warning/30 bg-warning/5 px-3 py-2 text-xs text-foreground-muted">
                          <span className="font-mono text-[10px] uppercase tracking-wider text-warning">
                            Task A:{" "}
                          </span>
                          {stage.noteLeft}
                        </p>
                      )}
                      {stage.noteRight && (
                        <p className="rounded-md border border-warning/30 bg-warning/5 px-3 py-2 text-xs text-foreground-muted">
                          <span className="font-mono text-[10px] uppercase tracking-wider text-warning">
                            Task B:{" "}
                          </span>
                          {stage.noteRight}
                        </p>
                      )}
                    </div>
                  )}

                  <div className="overflow-x-auto">
                    <table
                      className="w-full border-collapse text-left text-sm"
                      aria-describedby="changed-legend"
                    >
                      <caption className="sr-only">
                        {stage.title} aligned by field for Task A and Task B
                      </caption>
                      <thead>
                        <tr className="border-b border-border">
                          <th
                            scope="col"
                            className="w-[18%] px-3 py-2 font-mono text-[10px] uppercase tracking-wider text-foreground-dim"
                          >
                            Field
                          </th>
                          <th
                            scope="col"
                            className="w-[41%] px-3 py-2 font-mono text-[10px] uppercase tracking-wider text-foreground-dim"
                          >
                            <ColumnLabel
                              label="Task A"
                              id={leftId}
                              loaded={current.left}
                            />
                          </th>
                          <th
                            scope="col"
                            className="w-[41%] px-3 py-2 font-mono text-[10px] uppercase tracking-wider text-foreground-dim"
                          >
                            <ColumnLabel
                              label="Task B"
                              id={rightId}
                              loaded={current.right}
                            />
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {stage.rows.map((entry) => (
                          <ComparisonRowView
                            key={entry.key}
                            row={entry}
                          />
                        ))}
                      </tbody>
                    </table>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
}

function ColumnLabel({
  label,
  id,
  loaded,
}: {
  label: string;
  id: string;
  loaded: LoadedTaskRecord;
}) {
  if (loaded.status !== "ok") {
    return (
      <span>
        {label} <span className="normal-case text-danger">({id})</span>
      </span>
    );
  }
  return (
    <Link
      href={`/tasks/${encodeURIComponent(loaded.record.task.id)}`}
      className="inline-flex items-center gap-1 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/30 rounded-sm"
    >
      {label} <span className="normal-case">({loaded.record.task.id})</span>
      <ExternalLink className="h-3 w-3" aria-hidden="true" />
    </Link>
  );
}

function TaskHeader({
  label,
  id,
  loaded,
}: {
  label: string;
  id: string;
  loaded: LoadedTaskRecord;
}) {
  if (loaded.status !== "ok") {
    return (
      <Card className="border-danger/30">
        <CardHeader className="pb-2">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[10px] uppercase tracking-wider text-foreground-dim">
              {label}
            </span>
            <Badge variant="danger">
              {AVAILABILITY_LABEL[loaded.status]}
            </Badge>
          </div>
          <CardTitle className="mt-1 break-all font-mono text-sm">
            {id}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p role="alert" className="text-sm text-danger">
            {loaded.message}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline" size="sm">
              <Link href={`/tasks/${encodeURIComponent(id)}`}>
                Open original task link
              </Link>
            </Button>
            <Button asChild variant="ghost" size="sm">
              <Link href="/tasks">Task history</Link>
            </Button>
          </div>
        </CardContent>
      </Card>
    );
  }

  const task = loaded.record.task;
  const statusMeta = STATUS_BADGE[task.status];
  const taskHref = `/tasks/${encodeURIComponent(task.id)}`;

  return (
    <Card>
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-[10px] uppercase tracking-wider text-foreground-dim">
            {label}
          </span>
          <Badge variant={statusMeta.variant}>{statusMeta.label}</Badge>
        </div>
        <CardTitle className="mt-1 text-base">
          <Link
            href={taskHref}
            className="inline-flex items-start gap-1.5 rounded-sm hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/30"
          >
            {task.title}
            <ExternalLink
              className="mt-0.5 h-3.5 w-3.5 shrink-0 text-foreground-dim"
              aria-hidden="true"
            />
          </Link>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-2 text-xs text-foreground-muted">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-foreground-dim">{task.id}</span>
          <span aria-hidden="true">·</span>
          <span>{task.category}</span>
          <span aria-hidden="true">·</span>
          <span>{relativeTime(task.createdAt)}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {task.riskDecision && (
            <Badge
              variant={task.riskDecision === "approved" ? "success" : "danger"}
            >
              {task.riskDecision}
            </Badge>
          )}
          <Link href={taskHref} className="text-stellar hover:underline">
            View original task
          </Link>
        </div>
      </CardContent>
    </Card>
  );
}

function ComparisonRowView({ row }: { row: ComparisonRow }) {
  return (
    <tr
      className={cn(
        "border-b border-border/60 last:border-0",
        row.changed && "bg-warning/5"
      )}
    >
      <th
        scope="row"
        className="px-3 py-3 align-top text-xs font-medium text-foreground-muted"
      >
        <div className="flex flex-wrap items-center gap-2">
          <span>{row.label}</span>
          {row.changed && <Badge variant="warning">Changed</Badge>}
        </div>
      </th>
      <ComparisonCellView row={row} cell={row.left} changed={row.changed} />
      <ComparisonCellView row={row} cell={row.right} changed={row.changed} />
    </tr>
  );
}

function ComparisonCellView({
  row,
  cell,
  changed,
}: {
  row: ComparisonRow;
  cell: ComparisonCell;
  changed: boolean;
}) {
  return (
    <td
      className={cn(
        "px-3 py-3 align-top text-xs",
        changed && "border-l-2 border-warning/60 bg-warning/5"
      )}
      data-changed={changed ? "true" : undefined}
    >
      {changed && <span className="sr-only">Changed: </span>}
      <CellValue row={row} cell={cell} />
    </td>
  );
}

function CellValue({
  row,
  cell,
}: {
  row: ComparisonRow;
  cell: ComparisonCell;
}) {
  if (cell.status === "unavailable") {
    return (
      <span className="font-mono text-[11px] text-danger">
        {cell.hint ?? "Unavailable"}
      </span>
    );
  }
  if (cell.status === "missing" || cell.value === null) {
    return (
      <span className="font-mono text-[11px] italic text-foreground-dim">
        {cell.hint ?? "Not recorded"}
      </span>
    );
  }
  if (Array.isArray(cell.value)) {
    if (cell.value.length === 0) {
      return (
        <span className="font-mono text-[11px] italic text-foreground-dim">
          None recorded
        </span>
      );
    }
    return (
      <ul className="list-disc space-y-1 pl-4 marker:text-foreground-dim">
        {cell.value.map((item, index) => (
          <li key={index} className="break-words">
            {item}
          </li>
        ))}
      </ul>
    );
  }

  const text = String(cell.value);
  if (row.key === "txHash" && /^[0-9a-f]{64}$/i.test(text)) {
    return (
      <a
        href={`${AGENT_MESH.explorer}/tx/${text}`}
        target="_blank"
        rel="noreferrer"
        title={text}
        className="inline-flex items-start gap-1 break-all font-mono text-[11px] text-settlement hover:underline"
      >
        {shorten(text, 12, 8)}
        <ExternalLink className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
      </a>
    );
  }

  return (
    <span
      className={cn(
        "break-words",
        row.kind === "code"
          ? "font-mono text-[11px]"
          : "text-foreground-muted"
      )}
    >
      {text}
    </span>
  );
}
