/**
 * Shared structured tracing for AgentMesh task pipelines.
 *
 * A trace record is the transport-neutral unit that every process writes when a
 * stage starts or finishes. Records carry the task correlation, stage, attempt,
 * elapsed time and outcome so a slow stage can be located across the Express
 * pipeline, direct skill calls and delegated AXL agents.
 *
 * Telemetry deliberately excludes prompts, provider bodies, keys and account
 * secrets. Only the fields on {@link TraceRecord} are serialized, and free-form
 * detail is passed through {@link redactText} before it is stored or logged.
 */
import { z } from "zod";

export const TraceStageSchema = z.enum([
  "discovery",
  "research",
  "risk",
  "execution",
  "settlement",
]);
export type TraceStage = z.infer<typeof TraceStageSchema>;

export const TraceOutcomeSchema = z.enum([
  "started",
  "succeeded",
  "failed",
  "rejected",
  "incomplete",
]);
export type TraceOutcome = z.infer<typeof TraceOutcomeSchema>;

export type TraceEndOutcome = Exclude<TraceOutcome, "started">;

export const TraceTransportSchema = z.enum(["direct", "axl"]);
export type TraceTransport = z.infer<typeof TraceTransportSchema>;

/** Correlation handed to a delegated agent. It contains no skill input. */
export const TraceContextSchema = z.object({
  traceId: z.string().min(1),
  taskId: z.string().min(1),
  stage: TraceStageSchema,
  attempt: z.number().int().positive(),
  startedAt: z.string().min(1),
  parentTraceId: z.string().min(1).optional(),
});
export type TraceContext = z.infer<typeof TraceContextSchema>;

export const TraceRecordSchema = TraceContextSchema.extend({
  outcome: TraceOutcomeSchema,
  endedAt: z.string().min(1).optional(),
  elapsedMs: z.number().nonnegative().optional(),
  agent: z.string().optional(),
  transport: TraceTransportSchema.optional(),
  detail: z.string().optional(),
});
export type TraceRecord = z.infer<typeof TraceRecordSchema>;

export const STAGE_ORDER: readonly TraceStage[] = [
  "discovery",
  "research",
  "risk",
  "execution",
  "settlement",
];

const REDACTED = "[redacted]";
const MAX_DETAIL_LENGTH = 240;

const SECRET_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bS[A-Z2-7]{55}\b/g, "[redacted-stellar-seed]"],
  [/\bgithub_pat_[A-Za-z0-9_]{10,}\b/g, "[redacted-token]"],
  [
    /\b(?:sk|gsk|ghp|gho|ghs|ghu|xoxb|xoxp|xoxa|xoxr|AKIA)[-_][A-Za-z0-9_-]{8,}\b/g,
    "[redacted-token]",
  ],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]"],
  [
    /\b(api[_-]?key|secret|password|token|seed)\b\s*[:=]\s*["']?[^\s"',;]+/gi,
    "$1=[redacted]",
  ],
  [/-----BEGIN[^-]+-----[\s\S]*?-----END[^-]+-----/g, "[redacted-pem]"],
  [/\b[0-9a-fA-F]{64}\b/g, "[redacted-key]"],
];

const SENSITIVE_KEY_PARTS = [
  "prompt",
  "system",
  "message",
  "content",
  "body",
  "request",
  "response",
  "finding",
  "seed",
  "secret",
  "privatekey",
  "apikey",
  "authorization",
  "cookie",
  "password",
  "credential",
  "token",
] as const;

function isSensitiveKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, "");
  return SENSITIVE_KEY_PARTS.some((part) => normalized.includes(part));
}

/** Remove secrets and truncate free-form text before it reaches telemetry. */
export function redactText(value: string, maxLength = MAX_DETAIL_LENGTH): string {
  let text = String(value ?? "");
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    text = text.replace(pattern, replacement);
  }
  if (text.length > maxLength) text = `${text.slice(0, maxLength)}…`;
  return text;
}

/** Deep-redact a value while preserving its shape. Sensitive keys are dropped. */
export function redactValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === "string") return redactText(value);
  if (Array.isArray(value)) return value.map((item) => redactValue(item, seen));
  if (value && typeof value === "object") {
    if (seen.has(value)) return "[circular]";
    seen.add(value);
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      result[key] = isSensitiveKey(key) ? REDACTED : redactValue(entry, seen);
    }
    return result;
  }
  return value;
}

/**
 * Keep only the telemetry fields and redact the free-form detail. This is the
 * single choke point used by storage and logging so extra fields (for example
 * an accidentally attached prompt) can never reach output.
 */
export function sanitizeTraceRecord(record: TraceRecord): TraceRecord {
  const parsed = TraceRecordSchema.safeParse(record);
  const source = parsed.success ? parsed.data : (record as TraceRecord);
  return {
    traceId: String(source.traceId ?? ""),
    taskId: String(source.taskId ?? ""),
    stage: source.stage,
    attempt: Math.max(1, Math.trunc(Number(source.attempt ?? 1))),
    startedAt: String(source.startedAt ?? ""),
    outcome: source.outcome,
    ...(source.endedAt ? { endedAt: String(source.endedAt) } : {}),
    ...(source.elapsedMs != null
      ? { elapsedMs: Math.max(0, Number(source.elapsedMs)) }
      : {}),
    ...(source.agent ? { agent: redactText(String(source.agent), 64) } : {}),
    ...(source.transport ? { transport: source.transport } : {}),
    ...(source.parentTraceId ? { parentTraceId: String(source.parentTraceId) } : {}),
    ...(source.detail ? { detail: redactText(String(source.detail)) } : {}),
  };
}

export type TraceLogger = (record: TraceRecord) => void;
export type TraceSink = (line: string) => void;

/** Structured JSON-line logger. One trace record per line. */
export function createTraceLogger(
  sink: TraceSink = (line) => console.log(line)
): TraceLogger {
  return (record) => {
    sink(JSON.stringify({ type: "trace", ...sanitizeTraceRecord(record) }));
  };
}

export type TraceSpan = {
  context: TraceContext;
  record: TraceRecord;
};

/**
 * Build a child correlation for a forwarded AXL request. The task id and
 * parent link are preserved so a delegated chain stays under one task.
 */
export function deriveTraceContext(
  parent: TraceContext,
  stage: TraceStage,
  options: { attempt?: number; traceId?: string; now?: () => number } = {}
): TraceContext {
  const now = options.now ?? (() => Date.now());
  const attempt = options.attempt ?? 1;
  return {
    traceId: options.traceId ?? `${parent.traceId}.${stage}.${attempt}`,
    taskId: parent.taskId,
    stage,
    attempt,
    startedAt: new Date(now()).toISOString(),
    parentTraceId: parent.traceId,
  };
}

export type TraceStartInput = {
  taskId: string;
  stage: TraceStage;
  attempt?: number;
  agent?: string;
  transport?: TraceTransport;
  parentTraceId?: string;
  traceId?: string;
};

type OpenSpan = {
  context: TraceContext;
  startedMs: number;
  agent?: string;
  transport?: TraceTransport;
};

type TraceRecorderOptions = {
  now?: () => number;
  newTraceId?: () => string;
  logger?: TraceLogger;
};

function defaultTraceId(): string {
  const cryptoObject = globalThis.crypto;
  if (cryptoObject && typeof cryptoObject.randomUUID === "function") {
    return cryptoObject.randomUUID();
  }
  return `trace-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Tracks stage spans for any number of interleaved tasks. Attempts are counted
 * per task and stage, so a retried stage naturally produces attempt 2, 3, ...
 */
export class TraceRecorder {
  private readonly now: () => number;
  private readonly newTraceId: () => string;
  private readonly logger?: TraceLogger;
  private readonly records: TraceRecord[] = [];
  private readonly open = new Map<string, OpenSpan>();
  private readonly attempts = new Map<string, number>();

  constructor(options: TraceRecorderOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.newTraceId = options.newTraceId ?? defaultTraceId;
    this.logger = options.logger;
  }

  start(input: TraceStartInput): TraceSpan {
    const attemptKey = `${input.taskId}::${input.stage}`;
    const previous = this.attempts.get(attemptKey) ?? 0;
    const attempt = input.attempt ?? previous + 1;
    this.attempts.set(attemptKey, Math.max(attempt, previous));

    const startedMs = this.now();
    const context: TraceContext = {
      traceId: input.traceId ?? this.newTraceId(),
      taskId: input.taskId,
      stage: input.stage,
      attempt,
      startedAt: new Date(startedMs).toISOString(),
      ...(input.parentTraceId ? { parentTraceId: input.parentTraceId } : {}),
    };
    const record: TraceRecord = {
      ...context,
      outcome: "started",
      ...(input.agent ? { agent: input.agent } : {}),
      ...(input.transport ? { transport: input.transport } : {}),
    };
    this.open.set(context.traceId, {
      context,
      startedMs,
      agent: input.agent,
      transport: input.transport,
    });
    this.records.push(record);
    this.logger?.(record);
    return { context, record: sanitizeTraceRecord(record) };
  }

  end(
    context: TraceContext,
    outcome: TraceEndOutcome,
    detail?: string,
    meta: { agent?: string; transport?: TraceTransport } = {}
  ): TraceRecord {
    const span = this.open.get(context.traceId);
    const endedMs = this.now();
    const startedMs = span?.startedMs ?? Date.parse(context.startedAt);
    const safeStart = Number.isFinite(startedMs) ? startedMs : endedMs;
    const agent = meta.agent ?? span?.agent;
    const transport = meta.transport ?? span?.transport;
    const record: TraceRecord = {
      ...context,
      outcome,
      endedAt: new Date(endedMs).toISOString(),
      elapsedMs: Math.max(0, endedMs - safeStart),
      ...(agent ? { agent } : {}),
      ...(transport ? { transport } : {}),
      ...(detail ? { detail: redactText(detail) } : {}),
    };
    this.open.delete(context.traceId);
    this.records.push(record);
    this.logger?.(record);
    return sanitizeTraceRecord(record);
  }

  succeed(
    context: TraceContext,
    detail?: string,
    meta?: { agent?: string; transport?: TraceTransport }
  ): TraceRecord {
    return this.end(context, "succeeded", detail, meta);
  }

  fail(
    context: TraceContext,
    detail?: string,
    meta?: { agent?: string; transport?: TraceTransport }
  ): TraceRecord {
    return this.end(context, "failed", detail, meta);
  }

  reject(
    context: TraceContext,
    detail?: string,
    meta?: { agent?: string; transport?: TraceTransport }
  ): TraceRecord {
    return this.end(context, "rejected", detail, meta);
  }

  markIncomplete(
    context: TraceContext,
    detail?: string,
    meta?: { agent?: string; transport?: TraceTransport }
  ): TraceRecord {
    return this.end(context, "incomplete", detail, meta);
  }

  /** Ingest a record produced by another process (for example an agent reply). */
  ingest(record: TraceRecord): void {
    this.records.push(sanitizeTraceRecord(record));
  }

  recordsFor(taskId?: string): TraceRecord[] {
    return dedupeTraces(
      this.records
        .filter((record) => !taskId || record.taskId === taskId)
        .map(sanitizeTraceRecord)
    );
  }

  reset(): void {
    this.records.length = 0;
    this.open.clear();
    this.attempts.clear();
  }
}

function preferTrace(current: TraceRecord, candidate: TraceRecord): TraceRecord {
  if (current.outcome === "started" && candidate.outcome !== "started") {
    return candidate;
  }
  if (candidate.outcome === "started" && current.outcome !== "started") {
    return current;
  }
  const currentEnd = current.endedAt ? Date.parse(current.endedAt) : 0;
  const candidateEnd = candidate.endedAt ? Date.parse(candidate.endedAt) : 0;
  return candidateEnd >= currentEnd ? candidate : current;
}

/**
 * Collapse the started placeholder and its completion into one record per
 * trace. A start without a matching end survives as an incomplete record.
 */
export function dedupeTraces(records: readonly TraceRecord[]): TraceRecord[] {
  const byTraceId = new Map<string, TraceRecord>();
  for (const record of records) {
    const existing = byTraceId.get(record.traceId);
    byTraceId.set(
      record.traceId,
      existing ? preferTrace(existing, record) : record
    );
  }
  return [...byTraceId.values()].sort(
    (a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt)
  );
}

/** Pull trace records carried on coordination events, newest completion wins. */
export function collectTraces(
  events: ReadonlyArray<{ trace?: TraceRecord }>
): TraceRecord[] {
  return dedupeTraces(
    events.flatMap((event) => (event.trace ? [event.trace] : []))
  );
}

export type StageDuration = {
  stage: TraceStage;
  attempts: number;
  completed: number;
  totalElapsedMs: number;
  averageElapsedMs: number;
  lastOutcome: TraceOutcome;
  incomplete: boolean;
  failed: boolean;
  rejected: boolean;
  records: TraceRecord[];
};

export type TaskDurationBreakdown = {
  taskId: string | null;
  stages: StageDuration[];
  /** Wall-clock span from the earliest start to the latest completion. */
  totalElapsedMs: number;
  /** Sum of completed stage durations (may exceed the span when stages overlap). */
  completedElapsedMs: number;
  incomplete: boolean;
  failed: boolean;
  rejected: boolean;
  records: TraceRecord[];
};

export function buildDurationBreakdown(
  records: readonly TraceRecord[],
  taskId?: string
): TaskDurationBreakdown {
  const filtered = dedupeTraces(
    records
      .map(sanitizeTraceRecord)
      .filter((record) => !taskId || record.taskId === taskId)
  );

  const byStage = new Map<TraceStage, TraceRecord[]>();
  for (const record of filtered) {
    const bucket = byStage.get(record.stage) ?? [];
    bucket.push(record);
    byStage.set(record.stage, bucket);
  }

  const stages: StageDuration[] = [];
  for (const stage of STAGE_ORDER) {
    const stageRecords = byStage.get(stage);
    if (!stageRecords?.length) continue;

    const completedRecords = stageRecords.filter(
      (record) => record.outcome !== "started" && record.elapsedMs != null
    );
    const totalElapsedMs = completedRecords.reduce(
      (sum, record) => sum + (record.elapsedMs ?? 0),
      0
    );
    const last = stageRecords[stageRecords.length - 1];

    stages.push({
      stage,
      attempts: stageRecords.length,
      completed: completedRecords.length,
      totalElapsedMs,
      averageElapsedMs:
        completedRecords.length > 0
          ? Math.round(totalElapsedMs / completedRecords.length)
          : 0,
      lastOutcome: last.outcome,
      incomplete: stageRecords.some((record) => record.outcome === "started"),
      failed: stageRecords.some((record) => record.outcome === "failed"),
      rejected: stageRecords.some((record) => record.outcome === "rejected"),
      records: stageRecords,
    });
  }

  const startTimes = filtered
    .map((record) => Date.parse(record.startedAt))
    .filter(Number.isFinite);
  const endTimes = filtered
    .filter((record) => record.outcome !== "started" && record.endedAt)
    .map((record) => Date.parse(record.endedAt as string))
    .filter(Number.isFinite);
  const span =
    startTimes.length > 0 && endTimes.length > 0
      ? Math.max(0, Math.max(...endTimes) - Math.min(...startTimes))
      : 0;

  return {
    taskId: taskId ?? null,
    stages,
    totalElapsedMs: span,
    completedElapsedMs: stages.reduce(
      (sum, stage) => sum + stage.totalElapsedMs,
      0
    ),
    incomplete: stages.some((stage) => stage.incomplete),
    failed: stages.some((stage) => stage.failed),
    rejected: stages.some((stage) => stage.rejected),
    records: filtered,
  };
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0 ms";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) {
    return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`;
  }
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes}m ${seconds}s`;
}

// Keep only a bounded number of in-flight stages per process. Task payloads
// never enter the tracing context or the logger.
export function createStageTracker() {
  const active = new Map<string, { recorder: TraceRecorder; span: TraceSpan }>();
  return (event: {
    taskId: string; type: string; skill?: string; data?: Record<string, unknown>;
  }): TraceRecord | undefined => {
    const { type, taskId, skill } = event;
    const current = active.get(taskId);
    if (type === "execution.failed" || type === "execution.confirmed" ||
        type === "skill.responded" || type === "task.completed") {
      if (!current) return;
      active.delete(taskId);
      const outcome = type === "execution.failed" || event.data?.status === "failed"
        ? "failed" : event.data?.decision === "rejected" ? "rejected" : "succeeded";
      return current.recorder.end(current.span.context, outcome);
    }
    const stage = type === "discovery.completed" ? "discovery" :
      type === "execution.requested" ? "settlement" :
      type === "skill.invoked" || type === "axl.send" ?
        skill === "score_risk" ? "risk" : skill === "execute_intent" ? "execution" :
        skill === "analyze_token" ? "research" : undefined : undefined;
    if (!stage) return;
    if (current) current.recorder.end(current.span.context, "succeeded");
    if (active.size >= 2048) active.delete(active.keys().next().value!);
    const recorder = new TraceRecorder({ logger: createTraceLogger() });
    const span = recorder.start({ taskId, stage, transport: type === "axl.send" ? "axl" : "direct" });
    active.set(taskId, { recorder, span });
    return span.record;
  };
}
