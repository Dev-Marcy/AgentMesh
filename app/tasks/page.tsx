"use client";

import { ProxyRetryNotice } from "@/components/proxy-retry-notice";

import { useEffect, useState } from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import { ArrowRight, Clock, CheckCircle, XCircle, Loader2, Plus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { watchTaskList } from "@/lib/tasks/watch";
import { cn, relativeTime } from "@/lib/utils";
import type { Task } from "@/lib/types";

export default function TasksPage() {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [retryKey, setRetryKey] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);

  useEffect(
    () =>
      watchTaskList(
        (next) => {
          setLoadError(!next);
          if (next) setTasks(next);
          setLoading(false);
        },
        { intervalMs: 3000 }
      ),
    [retryKey]
  );

  function toggleSelected(id: string) {
    setSelected((previous) => {
      if (previous.includes(id)) {
        return previous.filter((entry) => entry !== id);
      }
      if (previous.length >= 2) return previous;
      return [...previous, id];
    });
  }

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Tasks</h1>
          <p className="text-sm text-foreground-muted mt-1">
            Agent coordination runs on the AXL mesh. Select two tasks to compare decisions and receipts.
          </p>
        </div>
        <Button asChild size="sm">
          <Link href="/dashboard">
            <Plus className="h-4 w-4 mr-1.5" />
            New task
          </Link>
        </Button>
      </div>

      {loadError && <ProxyRetryNotice onRetry={() => setRetryKey((key) => key + 1)} />}
      {selected.length > 0 && (
        <div
          role="region"
          aria-label="Comparison selection"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-stellar/40 bg-stellar-soft px-4 py-3"
        >
          <div className="text-xs text-foreground-muted">
            <span className="font-medium text-foreground">{selected.length} of 2</span>{" "}
            tasks selected for comparison.
            <button
              type="button"
              onClick={() => setSelected([])}
              className="ml-2 rounded-sm underline hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/30"
            >
              Clear
            </button>
          </div>
          {selected.length === 2 ? (
            <Button asChild size="sm" variant="primary">
              <Link
                href={`/compare?a=${encodeURIComponent(selected[0])}&b=${encodeURIComponent(selected[1])}`}
              >
                Compare selected
              </Link>
            </Button>
          ) : (
            <Button size="sm" variant="outline" disabled>
              Select one more task
            </Button>
          )}
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center py-20">
          <Loader2 className="h-6 w-6 animate-spin text-foreground-muted" />
        </div>
      ) : tasks.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-20 gap-4 text-center">
          <p className="text-foreground-muted">No tasks yet.</p>
          <Button asChild variant="outline" size="sm">
            <Link href="/dashboard">Submit your first task</Link>
          </Button>
        </div>
      ) : (
        <div className="space-y-2">
          {tasks.map((task, i) => {
            const isSelected = selected.includes(task.id);
            const selectionLocked = !isSelected && selected.length >= 2;
            return (
              <motion.div
                key={task.id}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: i * 0.04 }}
                className="group flex items-center gap-3 rounded-xl border border-border/60 bg-surface/40 px-4 py-3.5 hover:border-border hover:bg-surface/70 transition-all"
              >
                <button
                  type="button"
                  onClick={() => toggleSelected(task.id)}
                  disabled={selectionLocked}
                  aria-pressed={isSelected}
                  aria-label={
                    isSelected
                      ? `Remove ${task.title} from comparison`
                      : `Select ${task.title} for comparison`
                  }
                  title={
                    selectionLocked
                      ? "Two tasks are already selected"
                      : isSelected
                        ? "Remove from comparison"
                        : "Select for comparison"
                  }
                  className={cn(
                    "flex h-7 w-7 shrink-0 items-center justify-center rounded-md border font-mono text-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/30 disabled:cursor-not-allowed disabled:opacity-40",
                    isSelected
                      ? "border-stellar/60 bg-stellar-soft text-stellar"
                      : "border-border bg-card-elevated text-foreground-dim hover:border-border-strong"
                  )}
                >
                  <span aria-hidden="true">{isSelected ? "✓" : ""}</span>
                </button>
                <Link
                  href={`/tasks/${task.id}`}
                  className="flex min-w-0 flex-1 items-center gap-4 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/30"
                >
                  <StatusIcon status={task.status} />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium truncate">{task.title}</p>
                    <p className="text-xs text-foreground-muted mt-0.5 truncate">{task.prompt}</p>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    {task.runState === "queued" ? <Badge variant="outline">Queued</Badge> : <StatusBadge status={task.status} />}
                    <span className="text-xs text-foreground-dim">{relativeTime(task.createdAt)}</span>
                    <ArrowRight className="h-4 w-4 text-foreground-dim opacity-0 group-hover:opacity-100 transition-opacity" />
                  </div>
                </Link>
              </motion.div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function StatusIcon({ status }: { status: Task["status"] }) {
  if (status === "execution-complete")
    return <CheckCircle className="h-4 w-4 text-success shrink-0" />;
  if (status === "failed")
    return <XCircle className="h-4 w-4 text-danger shrink-0" />;
  if (status === "submitted")
    return <Clock className="h-4 w-4 text-foreground-dim shrink-0" />;
  return <Loader2 className="h-4 w-4 text-primary animate-spin shrink-0" />;
}

function StatusBadge({ status }: { status: Task["status"] }) {
  if (status === "execution-complete")
    return <Badge variant="success" className="text-xs">complete</Badge>;
  if (status === "failed")
    return <Badge variant="danger" className="text-xs">failed</Badge>;
  return <Badge variant="outline" className="text-xs capitalize">{status}</Badge>;
}
