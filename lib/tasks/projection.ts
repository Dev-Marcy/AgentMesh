/**
 * The one place that turns coordination events into task state. The backend,
 * the file store and the detail page all use it, so a refresh shows the same
 * task as the live stream.
 *
 * State comes from each event's `type` and `data`. `payloadPreview` is display
 * text and is never read here.
 */
import type { CoordinationEvent, ExecutionResult, Task } from "@/lib/types";

export type TaskSnapshot = {
  task: Task;
  events: CoordinationEvent[];
  execution: ExecutionResult | null;
};

const TERMINAL: ReadonlySet<Task["status"]> = new Set<Task["status"]>(["execution-complete", "failed"]);

export function isTerminal(status: Task["status"]): boolean {
  return TERMINAL.has(status);
}

const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);
const num = (value: unknown) => (typeof value === "number" ? value : undefined);

/** Returns a new snapshot. A repeated event id, or another task's event, changes nothing. */
export function applyEvent(snapshot: TaskSnapshot, event: CoordinationEvent): TaskSnapshot {
  if (event.taskId !== snapshot.task.id || snapshot.events.some((seen) => seen.id === event.id)) {
    return snapshot;
  }

  const task: Task = { ...snapshot.task, updatedAt: event.timestamp };
  if (task.revision !== undefined) task.revision += 1;
  let execution = snapshot.execution;
  const data: Record<string, unknown> = event.data ?? {};
  // Once a task has ended, late progress no longer changes it. Receipts still do.
  const ended = isTerminal(task.status);

  switch (event.type) {
    case "discovery.completed":
      if (task.status === "submitted") task.status = "discovering";
      break;
    case "skill.invoked":
      if (task.status === "submitted" || task.status === "discovering") task.status = "coordinating";
      break;
    case "skill.responded":
      if (!ended && event.skill === "score_risk") {
        if (num(data.risk_score) !== undefined) task.riskScore = num(data.risk_score);
        if (data.decision === "approved" || data.decision === "rejected") task.riskDecision = data.decision;
        if (text(data.rationale)) task.finalSummary = text(data.rationale);
      }
      break;
    case "execution.requested":
      if (!ended) task.status = "execution-pending";
      break;
    case "execution.confirmed": {
      const txHash = text(data.txHash);
      // A transaction hash is proof of settlement, so it also outranks an earlier
      // failure, for example a timeout while waiting for the executor.
      if (txHash || !ended) {
        task.status = "execution-complete";
        delete task.failureReason;
      }
      if (txHash) {
        task.executionTxHash = txHash;
        task.executionLedger = num(data.ledger);
        execution = {
          taskId: task.id,
          operationId: text(data.operationId) ?? "stellar-payment",
          txHash,
          ledger: num(data.ledger),
          feeCharged: text(data.feeCharged),
          auditKey: text(data.auditKey),
          sourceAccount: text(data.sourceAccount),
          destinationAccount: text(data.destinationAccount),
          amountXlm: text(data.amountXlm),
          participants: Array.isArray(data.participants) ? data.participants.map(String) : undefined,
          status: "succeeded",
          logs: Array.isArray(data.logs) ? data.logs.map(String) : [],
          chain: "stellar-testnet",
          startedAt: event.timestamp,
          completedAt: event.timestamp,
        };
      }
      break;
    }
    case "execution.failed":
      if (!ended) {
        task.status = "failed";
        if (text(data.reason)) task.failureReason = text(data.reason);
      }
      break;
    case "audit.recorded":
      if (text(data.auditKey)) task.auditKey = text(data.auditKey);
      break;
    case "task.completed":
      if (!ended) task.status = "execution-complete";
      if (text(data.auditKey)) task.auditKey = text(data.auditKey);
      if (text(data.txHash)) task.executionTxHash = text(data.txHash);
      if (num(data.ledger) !== undefined) task.executionLedger = num(data.ledger);
      break;
  }

  if (event.fromAgent && !task.participants.includes(event.fromAgent)) {
    task.participants = [...task.participants, event.fromAgent];
  }

  return { task, events: [...snapshot.events, event], execution };
}

export function projectTask(snapshot: TaskSnapshot, events: readonly CoordinationEvent[]): TaskSnapshot {
  return events.reduce(applyEvent, snapshot);
}
