import { z } from "zod";
import { AGENT_MESH } from "@/lib/constants";
import { redactText } from "@/lib/redact";
import {
  CoordinationEventTypeSchema,
  TaskCategorySchema,
  TaskStatusSchema,
  type CoordinationEvent,
  type ExecutionResult,
  type Task,
} from "@/lib/types";

/**
 * Versioned, portable task report. The report is a review artefact: it is
 * deterministic for a given run and never carries prompts, provider payloads or
 * private configuration.
 */

export const REPORT_SCHEMA = "agentmesh.task-report" as const;
export const REPORT_VERSION = 1 as const;
export const MAX_REPORT_BYTES = 1_000_000;
export const MAX_REPORT_EVENTS = 2_000;

const EventLayerSchema = z.enum(["stellar", "gensyn", "system"]);

export const ReportEventSchema = z.object({
  id: z.string().min(1),
  type: CoordinationEventTypeSchema,
  layer: EventLayerSchema,
  timestamp: z.string().min(1),
  fromAgent: z.string().nullable(),
  toAgent: z.string().nullable(),
  skill: z.string().nullable(),
  summary: z.string().nullable(),
});
export type ReportEvent = z.infer<typeof ReportEventSchema>;

export const ReportReceiptSchema = z.object({
  chain: z.literal("stellar-testnet"),
  operationId: z.string().nullable(),
  txHash: z.string().nullable(),
  ledger: z.number().nullable(),
  feeCharged: z.string().nullable(),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  explorerUrl: z.string().nullable(),
});
export type ReportReceipt = z.infer<typeof ReportReceiptSchema>;

export const TaskReportSchema = z.object({
  schema: z.literal(REPORT_SCHEMA),
  version: z.literal(REPORT_VERSION),
  generatedAt: z.string().min(1),
  task: z.object({
    id: z.string().min(1),
    title: z.string(),
    category: TaskCategorySchema,
    status: TaskStatusSchema,
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1),
    participants: z.array(z.string()),
  }),
  decision: z.object({
    riskScore: z.number().nullable(),
    outcome: z.enum(["approved", "rejected"]).nullable(),
    rationale: z.string().nullable(),
  }),
  outcome: z.object({
    status: TaskStatusSchema,
    completedAt: z.string().nullable(),
    summary: z.string().nullable(),
    missing: z.array(z.string()),
  }),
  events: z.array(ReportEventSchema).max(MAX_REPORT_EVENTS),
  receipt: ReportReceiptSchema.nullable(),
  redaction: z.object({
    applied: z.literal(true),
    omitted: z.array(z.string()),
    note: z.string(),
  }),
});
export type TaskReport = z.infer<typeof TaskReportSchema>;

export type ReportSource = {
  task: Task;
  events: CoordinationEvent[];
  execution: ExecutionResult | null;
};

export type BuildReportOptions = {
  /** Injected in tests so the export is byte-for-byte deterministic. */
  generatedAt?: string;
  maxEvents?: number;
};

export type ReportParseError = {
  code: "too_large" | "invalid_json" | "unsupported_version" | "invalid_schema";
  message: string;
  issues?: string[];
};

export type ReportParseResult =
  | { ok: true; report: TaskReport }
  | { ok: false; error: ReportParseError };

const OMITTED_FIELDS = [
  "task.prompt",
  "events[].data (provider payloads)",
  "events[].fromPeerId (transport identifiers)",
  "events[].toPeerId (transport identifiers)",
] as const;

const REDACTION_NOTE =
  "Raw prompts, provider payloads and private configuration are removed. Free text is scanned for secret-like values and truncated.";

function compareEvents(a: CoordinationEvent, b: CoordinationEvent): number {
  if (a.timestamp !== b.timestamp) return a.timestamp < b.timestamp ? -1 : 1;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

function describeMissingFields(
  task: Task,
  receipt: ReportReceipt | null,
  omittedEventCount: number
): string[] {
  const missing: string[] = [];

  if (task.status === "failed") {
    missing.push(
      "The run failed before completion, so later events and a receipt may be absent."
    );
  }
  if (task.status !== "execution-complete" && task.status !== "failed") {
    missing.push(
      "The run has not finished; the decision, outcome and receipt may still be pending."
    );
  }
  if (!task.riskDecision) {
    missing.push("No risk decision was recorded for this run.");
  }
  if (task.riskDecision === "rejected") {
    missing.push(
      "The risk decision rejected the run, so no Stellar payment was submitted."
    );
  }
  if (task.riskDecision === "approved" && !receipt) {
    missing.push("The run was approved but no Stellar receipt was recorded.");
  }
  if (!receipt && task.riskDecision !== "rejected") {
    missing.push("No Stellar transaction receipt is available.");
  }
  if (omittedEventCount > 0) {
    missing.push(
      `${omittedEventCount} older event(s) were omitted to bound the report size.`
    );
  }

  return missing;
}

function buildReceipt(source: ReportSource): ReportReceipt | null {
  const { task, execution } = source;
  const txHash = execution?.txHash ?? task.executionTxHash ?? null;
  const ledger = execution?.ledger ?? task.executionLedger ?? null;

  if (!execution && !txHash && ledger === null) return null;

  return {
    chain: "stellar-testnet",
    operationId: execution?.operationId ?? null,
    txHash,
    ledger,
    feeCharged: execution?.feeCharged ?? null,
    startedAt: execution?.startedAt ?? null,
    completedAt: execution?.completedAt ?? null,
    explorerUrl: txHash ? `${AGENT_MESH.explorer}/tx/${txHash}` : null,
  };
}

/**
 * Builds a deterministic, redacted report from a task run. Events are ordered
 * by timestamp then id; only the most recent `maxEvents` are kept.
 */
export function buildTaskReport(
  source: ReportSource,
  options: BuildReportOptions = {}
): TaskReport {
  const { task } = source;
  const generatedAt = options.generatedAt ?? new Date().toISOString();
  const maxEvents = Math.max(1, Math.floor(options.maxEvents ?? MAX_REPORT_EVENTS));

  const ordered = [...source.events].sort(compareEvents);
  const kept = ordered.slice(-maxEvents);
  const omittedEventCount = ordered.length - kept.length;

  const receipt = buildReceipt(source);
  const rationale = task.finalSummary ? redactText(task.finalSummary) : null;
  const isTerminal =
    task.status === "execution-complete" || task.status === "failed";

  return {
    schema: REPORT_SCHEMA,
    version: REPORT_VERSION,
    generatedAt,
    task: {
      id: task.id,
      title: redactText(task.title, 200),
      category: task.category,
      status: task.status,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
      participants: [...task.participants],
    },
    decision: {
      riskScore: task.riskScore ?? null,
      outcome: task.riskDecision ?? null,
      rationale,
    },
    outcome: {
      status: task.status,
      completedAt: isTerminal ? task.updatedAt : null,
      summary: rationale,
      missing: describeMissingFields(task, receipt, omittedEventCount),
    },
    events: kept.map((event) => ({
      id: event.id,
      type: event.type,
      layer: event.layer,
      timestamp: event.timestamp,
      fromAgent: event.fromAgent ?? null,
      toAgent: event.toAgent ?? null,
      skill: event.skill ?? null,
      summary: event.payloadPreview ? redactText(event.payloadPreview) : null,
    })),
    receipt,
    redaction: {
      applied: true,
      omitted: [...OMITTED_FIELDS],
      note: REDACTION_NOTE,
    },
  };
}

/** Serializes a report with stable key order for reproducible exports. */
export function serializeTaskReport(report: TaskReport): string {
  return JSON.stringify(report, null, 2);
}

function formatBytes(bytes: number): string {
  if (bytes < 1_000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${(bytes / 1_000).toFixed(1)} KB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

function fail(code: ReportParseError["code"], message: string): ReportParseResult {
  return { ok: false, error: { code, message } };
}

/**
 * Validates and parses an imported report. Size and version are checked before
 * schema validation so the viewer can explain the failure precisely.
 */
export function parseTaskReport(input: string): ReportParseResult {
  if (typeof input !== "string" || input.trim() === "") {
    return fail("invalid_json", "The report file is empty.");
  }

  const bytes = new TextEncoder().encode(input).length;
  if (bytes > MAX_REPORT_BYTES) {
    return fail(
      "too_large",
      `The report is ${formatBytes(bytes)}; the limit is ${formatBytes(MAX_REPORT_BYTES)}.`
    );
  }

  let raw: unknown;
  try {
    raw = JSON.parse(input);
  } catch {
    return fail("invalid_json", "The report is not valid JSON.");
  }

  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return fail("invalid_json", "The report must be a JSON object.");
  }

  const record = raw as Record<string, unknown>;
  if (record.schema !== REPORT_SCHEMA) {
    return fail("invalid_schema", "This file is not an AgentMesh task report.");
  }

  if (typeof record.version !== "number") {
    return fail("invalid_schema", "The report is missing a numeric schema version.");
  }
  if (record.version !== REPORT_VERSION) {
    return fail(
      "unsupported_version",
      `Report version ${record.version} is not supported; this viewer reads version ${REPORT_VERSION}.`
    );
  }

  const parsed = TaskReportSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: "invalid_schema",
        message: "The report does not match the version 1 schema.",
        issues: parsed.error.issues.slice(0, 8).map((issue) => {
          const path = issue.path.join(".") || "(root)";
          return `${path}: ${issue.message}`;
        }),
      },
    };
  }

  return { ok: true, report: parsed.data };
}
