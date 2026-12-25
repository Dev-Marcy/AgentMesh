import { z } from "zod";
import {
  CoordinationEventSchema,
  ExecutionResultSchema,
  TaskSchema,
  type CoordinationEvent,
  type ExecutionResult,
  type Task,
} from "@/lib/types";

export const TaskRecordSchema = z.object({
  task: TaskSchema,
  events: z.array(CoordinationEventSchema).default([]),
  execution: ExecutionResultSchema.nullable().default(null),
});
export type TaskRecord = z.infer<typeof TaskRecordSchema>;

export type LoadedTaskRecord =
  | { status: "ok"; record: TaskRecord }
  | { status: "missing" | "denied" | "unavailable"; message: string };

type FetchLike = (
  input: string,
  init?: RequestInit
) => Promise<Pick<Response, "ok" | "status" | "json">>;

/** Reads a stored task through the read-only API. Never creates or runs a task. */
export async function loadTaskRecord(
  id: string,
  fetchImpl: FetchLike = fetch
): Promise<LoadedTaskRecord> {
  const trimmed = id.trim();
  if (!trimmed) {
    return { status: "missing", message: "No task ID was provided." };
  }

  let response: Pick<Response, "ok" | "status" | "json">;
  try {
    response = await fetchImpl(
      `/api/tasks/${encodeURIComponent(trimmed)}`,
      { method: "GET", cache: "no-store" }
    );
  } catch {
    return {
      status: "unavailable",
      message: "The task service could not be reached.",
    };
  }

  if (response.status === 404) {
    return { status: "missing", message: "Task not found." };
  }
  if (response.status === 401 || response.status === 403) {
    return { status: "denied", message: "Access to this task was denied." };
  }
  if (!response.ok) {
    return {
      status: "unavailable",
      message: `Task record is unavailable (HTTP ${response.status}).`,
    };
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return {
      status: "unavailable",
      message: "The task record response was not valid JSON.",
    };
  }

  const parsed = TaskRecordSchema.safeParse(body);
  if (!parsed.success) {
    return {
      status: "unavailable",
      message: "The task record is incomplete or malformed.",
    };
  }
  return { status: "ok", record: parsed.data };
}

export type ComparisonValue = string | number | string[];
export type ComparisonCell = {
  value: ComparisonValue | null;
  status: "present" | "missing" | "unavailable";
  hint?: string;
};
export type ComparisonRow = {
  key: string;
  label: string;
  kind: "text" | "code" | "list";
  left: ComparisonCell;
  right: ComparisonCell;
  changed: boolean;
};
export type ComparisonStage = {
  key: string;
  title: string;
  description: string;
  noteLeft?: string;
  noteRight?: string;
  rows: ComparisonRow[];
};
export type ComparisonResult = {
  stages: ComparisonStage[];
  totalFields: number;
  changedFields: number;
};

type FieldSpec = {
  key: string;
  label: string;
  kind: "text" | "code" | "list";
};

type StageExtraction = {
  cells: Record<string, ComparisonCell>;
  fields: FieldSpec[];
  note?: string;
  missingHint: string;
};

type StageBuilder = {
  key: string;
  title: string;
  description: string;
  baseFields: FieldSpec[];
  extract: (record: TaskRecord) => StageExtraction;
};

const RESEARCH_FIELDS: FieldSpec[] = [
  { key: "agent", label: "Agent", kind: "code" },
  { key: "token", label: "Token", kind: "code" },
  { key: "pair", label: "Pair", kind: "code" },
  { key: "liquidity", label: "Liquidity", kind: "text" },
  { key: "volatility24h", label: "24h volatility", kind: "text" },
  { key: "sentiment", label: "Sentiment", kind: "text" },
  { key: "summary", label: "Summary", kind: "text" },
  { key: "findings", label: "Agent findings", kind: "list" },
];

const RISK_FIELDS: FieldSpec[] = [
  { key: "agent", label: "Evaluator", kind: "code" },
  { key: "risk_score", label: "Risk score", kind: "code" },
  { key: "decision", label: "Decision", kind: "code" },
  { key: "threshold", label: "Approval threshold", kind: "code" },
  { key: "rationale", label: "Rationale", kind: "text" },
  { key: "factors", label: "Risk factors", kind: "list" },
];

const OUTCOME_FIELDS: FieldSpec[] = [
  { key: "status", label: "Task status", kind: "code" },
  { key: "decision", label: "Risk decision", kind: "code" },
  { key: "settlement", label: "Settlement outcome", kind: "text" },
  { key: "terminalEvent", label: "Terminal event", kind: "text" },
  { key: "participants", label: "Participants", kind: "list" },
];

const TRANSACTION_FIELDS: FieldSpec[] = [
  { key: "status", label: "Receipt status", kind: "code" },
  { key: "chain", label: "Network", kind: "code" },
  { key: "txHash", label: "Transaction hash", kind: "code" },
  { key: "ledger", label: "Ledger", kind: "code" },
  { key: "feeCharged", label: "Fee charged", kind: "code" },
  { key: "operationId", label: "Operation ID", kind: "code" },
  { key: "auditKey", label: "Audit key", kind: "code" },
];

function humanize(key: string): string {
  const text = key.replace(/[_-]+/g, " ").trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cellFromValue(
  value: unknown,
  hint = "Not recorded"
): ComparisonCell {
  if (value === undefined || value === null || value === "")
    return { value: null, status: "missing", hint };
  if (Array.isArray(value)) {
    const items = value
      .filter((item) => item !== null && item !== undefined && item !== "")
      .map((item) =>
        typeof item === "string"
          ? item
          : typeof item === "number" || typeof item === "boolean"
            ? String(item)
            : (JSON.stringify(item) ?? String(item))
      );
    return { value: items, status: "present" };
  }
  if (typeof value === "string" || typeof value === "number")
    return { value, status: "present" };
  if (typeof value === "boolean")
    return { value: String(value), status: "present" };
  return {
    value: JSON.stringify(value) ?? String(value),
    status: "present",
  };
}

function latestResponse(
  events: CoordinationEvent[],
  skill: string
): CoordinationEvent | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (
      event.type === "skill.responded" &&
      event.skill === skill
    )
      return event;
  }
  return undefined;
}

function latestEventOfType(
  events: CoordinationEvent[],
  types: CoordinationEvent["type"][]
): CoordinationEvent | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    if (types.includes(events[i].type)) return events[i];
  }
  return undefined;
}

function extraFields(
  data: Record<string, unknown>,
  known: FieldSpec[],
  exclude: string[] = []
): FieldSpec[] {
  const knownKeys = new Set([...known.map((field) => field.key), ...exclude]);
  return Object.keys(data)
    .filter((key) => !knownKeys.has(key))
    .sort()
    .map((key) => ({ key, label: humanize(key), kind: "text" as const }));
}

function extractResearch(record: TaskRecord): StageExtraction {
  const response = latestResponse(record.events, "analyze_token");
  if (!response) {
    return {
      cells: {},
      fields: RESEARCH_FIELDS,
      note: "Stage not reached — no research response was recorded.",
      missingHint: "Stage not reached",
    };
  }

  const data = response && isRecord(response.data) ? response.data : {};
  const cells: Record<string, ComparisonCell> = {
    agent: cellFromValue(response.fromAgent, "Agent not recorded"),
  };
  for (const field of RESEARCH_FIELDS) {
    if (field.key === "agent") continue;
    cells[field.key] = cellFromValue(data[field.key], "Field not recorded");
  }

  const extras = extraFields(data, RESEARCH_FIELDS, ["task_id"]);
  for (const field of extras) {
    cells[field.key] = cellFromValue(data[field.key], "Field not recorded");
  }

  return {
    cells,
    fields: [...RESEARCH_FIELDS, ...extras],
    note: isRecord(response.data)
      ? undefined
      : "Stage incomplete — the research response had no structured findings.",
    missingHint: "Field not recorded",
  };
}

function extractRisk(record: TaskRecord): StageExtraction {
  const { task } = record;
  const response = latestResponse(record.events, "score_risk");
  const data = isRecord(response?.data) ? response.data : {};
  const hasTaskFallback =
    task.riskScore !== undefined ||
    task.riskDecision !== undefined ||
    task.finalSummary !== undefined;

  if (!response && !hasTaskFallback) {
    return {
      cells: {},
      fields: RISK_FIELDS,
      note: "Stage not reached — no risk assessment was recorded.",
      missingHint: "Stage not reached",
    };
  }

  const cells: Record<string, ComparisonCell> = {
    agent: cellFromValue(response?.fromAgent, "Evaluator not recorded"),
    risk_score: cellFromValue(
      data.risk_score ?? task.riskScore,
      "Field not recorded"
    ),
    decision: cellFromValue(
      data.decision ?? task.riskDecision,
      "Field not recorded"
    ),
    threshold: cellFromValue(data.threshold, "Field not recorded"),
    rationale: cellFromValue(
      data.rationale ?? task.finalSummary,
      "Field not recorded"
    ),
    factors: cellFromValue(data.factors, "Field not recorded"),
  };

  const extras = extraFields(data, RISK_FIELDS, ["task_id"]);
  for (const field of extras) {
    cells[field.key] = cellFromValue(data[field.key], "Field not recorded");
  }

  const hasDecision = cells.decision.status === "present";
  const hasScore = cells.risk_score.status === "present";
  let note: string | undefined;
  if (response && !isRecord(response.data)) {
    note = "Stage incomplete — the risk response had no structured data.";
  } else if (!response) {
    note = "Risk event missing — showing the saved task decision.";
  } else if (!hasDecision && !hasScore) {
    note = "Stage incomplete — no decision or score was recorded.";
  }

  return {
    cells,
    fields: [...RISK_FIELDS, ...extras],
    note,
    missingHint: "Field not recorded",
  };
}

function extractOutcome(record: TaskRecord): StageExtraction {
  const { task, events, execution } = record;
  const terminal = latestEventOfType(events, [
    "task.completed",
    "execution.failed",
  ]);
  const participants = [...new Set(task.participants)].sort((a, b) =>
    a.localeCompare(b)
  );

  const cells: Record<string, ComparisonCell> = {
    status: cellFromValue(task.status, "Status not recorded"),
    decision: cellFromValue(task.riskDecision, "No decision recorded"),
    settlement: settlementOutcome(task, execution),
    terminalEvent: cellFromValue(
      terminal?.payloadPreview,
      "No terminal event recorded"
    ),
    participants:
      participants.length > 0
        ? { value: participants, status: "present" }
        : {
            value: null,
            status: "missing",
            hint: "No participants recorded",
          },
  };

  const incomplete = !["execution-complete", "failed"].includes(task.status);
  return {
    cells,
    fields: OUTCOME_FIELDS,
    note: incomplete
      ? "Stage incomplete — this task has not reached a terminal outcome."
      : undefined,
    missingHint: "Not recorded",
  };
}

function settlementOutcome(
  task: Task,
  execution: ExecutionResult | null
): ComparisonCell {
  const txHash = task.executionTxHash ?? execution?.txHash;
  if (task.riskDecision === "rejected") {
    return { value: "Rejected — no payment sent", status: "present" };
  }
  if (task.status === "failed" || execution?.status === "failed") {
    return { value: "Failed — no confirmed payment", status: "present" };
  }
  if (
    txHash &&
    (task.status === "execution-complete" ||
      execution?.status === "succeeded")
  ) {
    return {
      value: "Approved — settled on Stellar Testnet",
      status: "present",
    };
  }
  if (task.riskDecision === "approved") {
    return {
      value: "Approved — settlement pending or incomplete",
      status: "present",
    };
  }
  if (task.status === "execution-complete") {
    return { value: "Completed without a recorded decision", status: "present" };
  }
  return { value: null, status: "missing", hint: "Outcome not recorded" };
}

function extractTransaction(record: TaskRecord): StageExtraction {
  const { task, events, execution } = record;
  const confirmed = latestEventOfType(events, ["execution.confirmed"]);
  const confirmedData = isRecord(confirmed?.data) ? confirmed.data : {};
  const auditEvent = latestEventOfType(events, ["audit.recorded"]);
  const auditData = isRecord(auditEvent?.data) ? auditEvent.data : {};
  const completed = latestEventOfType(events, ["task.completed"]);
  const completedData = isRecord(completed?.data) ? completed.data : {};

  const txHash =
    task.executionTxHash ??
    execution?.txHash ??
    confirmedData.txHash ??
    completedData.txHash;
  const ledger =
    task.executionLedger ??
    execution?.ledger ??
    confirmedData.ledger ??
    completedData.ledger;
  const auditKey =
    task.auditKey ??
    auditData.auditKey ??
    completedData.auditKey;

  const hasReceipt =
    execution !== null ||
    txHash !== undefined ||
    ledger !== undefined ||
    auditKey !== undefined ||
    confirmed !== undefined ||
    auditEvent !== undefined;
  const rejected = task.riskDecision === "rejected";
  const missingHint = rejected
    ? "No receipt — rejected runs send no payment"
    : task.status === "execution-complete"
      ? "Receipt missing for completed task"
      : "No Stellar receipt recorded";

  if (!hasReceipt) {
    return {
      cells: {},
      fields: TRANSACTION_FIELDS,
      note: rejected
        ? "No transaction: the risk decision rejected this run."
        : task.status === "execution-complete"
          ? "Stage incomplete — receipt metadata is missing for this completed task."
          : "Stage not reached — no Stellar transaction receipt was recorded.",
      missingHint,
    };
  }

  const cells: Record<string, ComparisonCell> = {
    status: cellFromValue(
      execution?.status ?? (txHash ? "confirmed" : undefined),
      missingHint
    ),
    chain: cellFromValue(execution?.chain, "Field not recorded"),
    txHash: cellFromValue(txHash, missingHint),
    ledger: cellFromValue(ledger, missingHint),
    feeCharged: cellFromValue(
      execution?.feeCharged ?? confirmedData.feeCharged,
      missingHint
    ),
    operationId: cellFromValue(
      execution?.operationId ?? confirmedData.operationId,
      missingHint
    ),
    auditKey: cellFromValue(auditKey, missingHint),
  };

  const missingMetadata = [
    cells.txHash,
    cells.ledger,
    cells.feeCharged,
    cells.operationId,
    cells.auditKey,
  ].some((cell) => cell.status === "missing");

  return {
    cells,
    fields: TRANSACTION_FIELDS,
    note: missingMetadata
      ? "Stage incomplete — some receipt metadata is missing."
      : undefined,
    missingHint,
  };
}

const STAGE_BUILDERS: StageBuilder[] = [
  {
    key: "research",
    title: "Research & agent findings",
    description:
      "Structured research output aligned by field for each task's research stage.",
    baseFields: RESEARCH_FIELDS,
    extract: extractResearch,
  },
  {
    key: "risk",
    title: "Risk assessment",
    description:
      "Evaluator decision, score, and risk factors for each task.",
    baseFields: RISK_FIELDS,
    extract: extractRisk,
  },
  {
    key: "outcome",
    title: "Outcome",
    description:
      "Final task state, settlement outcome, terminal event, and participants.",
    baseFields: OUTCOME_FIELDS,
    extract: extractOutcome,
  },
  {
    key: "transaction",
    title: "Transaction receipt",
    description:
      "Stellar Testnet transaction and audit metadata recorded for each task.",
    baseFields: TRANSACTION_FIELDS,
    extract: extractTransaction,
  },
];

function canonical(cell: ComparisonCell): string {
  if (cell.status !== "present") return cell.status;
  if (Array.isArray(cell.value)) {
    return `[${[...cell.value].sort().map((item) => item.trim()).join("\u0000")}]`;
  }
  return String(cell.value).trim();
}

function cellsEqual(left: ComparisonCell, right: ComparisonCell): boolean {
  if (left.status !== right.status) return false;
  if (left.status !== "present") return true;
  return canonical(left) === canonical(right);
}

function extractSide(
  side: LoadedTaskRecord,
  builder: StageBuilder
): { extraction: StageExtraction; unavailable: boolean; message?: string } {
  if (side.status !== "ok") {
    return {
      extraction: {
        cells: {},
        fields: builder.baseFields,
        missingHint: "Unavailable",
      },
      unavailable: true,
      message: side.message,
    };
  }
  return { extraction: builder.extract(side.record), unavailable: false };
}

function mergeFields(specs: FieldSpec[][]): FieldSpec[] {
  const seen = new Set<string>();
  const merged: FieldSpec[] = [];
  for (const fields of specs) {
    for (const field of fields) {
      if (seen.has(field.key)) continue;
      seen.add(field.key);
      merged.push(field);
    }
  }
  return merged;
}

export function buildComparison(
  left: LoadedTaskRecord,
  right: LoadedTaskRecord
): ComparisonResult {
  let totalFields = 0;
  let changedFields = 0;

  const stages = STAGE_BUILDERS.map((builder) => {
    const leftSide = extractSide(left, builder);
    const rightSide = extractSide(right, builder);
    const fields = mergeFields([
      builder.baseFields,
      leftSide.extraction.fields,
      rightSide.extraction.fields,
    ]);

    const rows: ComparisonRow[] = fields.map((field) => {
      const leftCell: ComparisonCell = leftSide.unavailable
        ? { value: null, status: "unavailable", hint: "Unavailable" }
        : (leftSide.extraction.cells[field.key] ?? {
            value: null,
            status: "missing",
            hint: leftSide.extraction.missingHint,
          });
      const rightCell: ComparisonCell = rightSide.unavailable
        ? { value: null, status: "unavailable", hint: "Unavailable" }
        : (rightSide.extraction.cells[field.key] ?? {
            value: null,
            status: "missing",
            hint: rightSide.extraction.missingHint,
          });
      const changed =
        !leftSide.unavailable &&
        !rightSide.unavailable &&
        !cellsEqual(leftCell, rightCell);
      totalFields += 1;
      if (changed) changedFields += 1;
      return {
        key: field.key,
        label: field.label,
        kind: field.kind,
        left: leftCell,
        right: rightCell,
        changed,
      };
    });

    const stage: ComparisonStage = {
      key: builder.key,
      title: builder.title,
      description: builder.description,
      noteLeft: leftSide.unavailable
        ? leftSide.message
        : leftSide.extraction.note,
      noteRight: rightSide.unavailable
        ? rightSide.message
        : rightSide.extraction.note,
      rows,
    };
    return stage;
  });

  return { stages, totalFields, changedFields };
}
