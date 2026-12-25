import { createHash } from "node:crypto";

// Keep all Stellar data names below 64 bytes, including the longest suffix.
export function taskAuditNamespace(taskId: string): string {
  return `audit.v1.${createHash("sha256").update(taskId).digest("hex").slice(0, 32)}`;
}

export function sanitizeTaskId(taskId: string): string {
  return taskId.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 12) || "task";
}

/** Account data entries written by every settlement, keyed by their purpose. */
export function auditEntryNames(taskId: string) {
  const auditKey = taskAuditNamespace(taskId);
  return {
    auditKey,
    digest: `${auditKey}.sha256`,
    risk: `${auditKey}.risk`,
    agents: `${auditKey}.agents`,
  };
}
