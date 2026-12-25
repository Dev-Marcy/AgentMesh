import type { CoordinationEvent, Task } from "@/lib/types";

/** Bounded event retention for completed tasks (issue #65). */
export const DEFAULT_RETENTION_DAYS = 30;
const TERMINAL = new Set(["execution-complete", "failed"]);

export type ArchivableRecord = {
  task: Task & { archivedAt?: string };
  events: CoordinationEvent[];
  execution: unknown;
};

export function retentionCutoff(now: Date, retentionDays = DEFAULT_RETENTION_DAYS): Date {
  const days = Number.isFinite(retentionDays) && retentionDays >= 0
    ? retentionDays
    : DEFAULT_RETENTION_DAYS;
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
}

/** Eligible: terminal, not yet archived, last updated at or before cutoff. */
export function isEligibleForArchival(
  record: ArchivableRecord,
  cutoff: Date
): boolean {
  return (
    TERMINAL.has(record.task.status) &&
    !record.task.archivedAt &&
    Date.parse(record.task.updatedAt) <= cutoff.getTime()
  );
}

export function findEligible(
  records: Record<string, ArchivableRecord>,
  now = new Date(),
  retentionDays = DEFAULT_RETENTION_DAYS
): string[] {
  const cutoff = retentionCutoff(now, retentionDays);
  return Object.entries(records)
    .filter(([, record]) => isEligibleForArchival(record, cutoff))
    .map(([id]) => id)
    .sort();
}

/**
 * Prune verbose event payloads, retaining the minimal receipt/outcome
 * needed for audit: event identity/type/timestamp and the task's
 * execution hash, ledger, audit key and final summary. Idempotent:
 * archiving an already-archived record returns it unchanged, so an
 * interrupted cleanup can simply be re-run.
 */
export function archiveRecord<T extends ArchivableRecord>(
  record: T,
  archivedAt = new Date().toISOString()
): T {
  if (record.task.archivedAt) return record;
  return {
    ...record,
    task: { ...record.task, archivedAt },
    events: record.events.map((event) => ({
      id: event.id,
      taskId: event.taskId,
      type: event.type,
      timestamp: event.timestamp,
      layer: event.layer,
    })),
  };
}
