import assert from "node:assert/strict";
import test from "node:test";
import { redactText } from "@/lib/redact";
import {
  MAX_REPORT_BYTES,
  MAX_REPORT_EVENTS,
  REPORT_SCHEMA,
  REPORT_VERSION,
  buildTaskReport,
  parseTaskReport,
  serializeTaskReport,
  type ReportSource,
} from "./report";
import type { CoordinationEvent, ExecutionResult, Task } from "@/lib/types";

const FIXED_NOW = "2026-12-23T12:00:00.000Z";
const TX_HASH =
  "4d7c8b2a1e9f6c3d5b8a7f0c2d4e6f8a1b3c5d7e9f1a2b3c4d5e6f7a8b9c0d1e";
const SECRET_SEED = `S${"A".repeat(55)}`;
const API_KEY = "sk-live-abcdefghijklmnop";

function event(
  id: string,
  overrides: Partial<CoordinationEvent> = {}
): CoordinationEvent {
  return {
    id,
    taskId: "task-approved",
    type: "axl.send",
    layer: "gensyn",
    timestamp: "2026-12-23T10:00:00.000Z",
    ...overrides,
  };
}

function approvedSource(): ReportSource {
  const task: Task = {
    id: "task-approved",
    title: "Settle 0.1 XLM after risk approval",
    prompt: `RAW_PROMPT_MARKER secret seed ${SECRET_SEED} and api_key=${API_KEY}`,
    category: "execution-request",
    status: "execution-complete",
    createdAt: "2026-12-23T10:00:00.000Z",
    updatedAt: "2026-12-23T10:05:00.000Z",
    participants: ["research-alpha", "risk-sentinel", "execution-node"],
    riskScore: 7.2,
    riskDecision: "approved",
    executionTxHash: TX_HASH,
    executionLedger: 1_234_567,
    auditKey: "audit.taskappro",
    finalSummary: `Approved after review. Internal note api_key=${API_KEY}`,
  };
  const events: CoordinationEvent[] = [
    event("evt-03", {
      type: "skill.responded",
      timestamp: "2026-12-23T10:03:00.000Z",
      fromAgent: "risk-sentinel",
      skill: "score_risk",
      payloadPreview: "risk_score:7.2 decision:approved",
      data: { raw: "PROVIDER_PAYLOAD_BODY", authorization: "Bearer abcdef123456" },
    }),
    event("evt-01", {
      type: "task.submitted",
      layer: "system",
      timestamp: "2026-12-23T10:01:00.000Z",
      payloadPreview: "New execution-request task accepted",
    }),
    event("evt-02", {
      type: "axl.send",
      timestamp: "2026-12-23T10:02:00.000Z",
      fromAgent: "orchestrator",
      toAgent: "research-alpha",
      fromPeerId: "peer-from-identifier",
      toPeerId: "peer-to-identifier",
      payloadPreview: `Dispatching analyze_token with ${SECRET_SEED}`,
    }),
    event("evt-04", {
      type: "execution.confirmed",
      layer: "stellar",
      timestamp: "2026-12-23T10:04:00.000Z",
      fromAgent: "execution-node",
      payloadPreview: `Transaction ${TX_HASH} confirmed`,
      data: { txHash: TX_HASH, ledger: 1_234_567 },
    }),
  ];
  const execution: ExecutionResult = {
    taskId: "task-approved",
    operationId: "audit.taskappro",
    status: "succeeded",
    txHash: TX_HASH,
    ledger: 1_234_567,
    feeCharged: "400 stroops",
    chain: "stellar-testnet",
    startedAt: "2026-12-23T10:04:00.000Z",
    completedAt: "2026-12-23T10:05:00.000Z",
    logs: ["signed", "submitted"],
  };
  return { task, events, execution };
}

function rejectedSource(): ReportSource {
  const source = approvedSource();
  return {
    task: {
      ...source.task,
      id: "task-rejected",
      status: "execution-complete",
      riskScore: 3.1,
      riskDecision: "rejected",
      executionTxHash: undefined,
      executionLedger: undefined,
      finalSummary: "Risk policy rejected the request.",
    },
    events: source.events.map((entry) => ({ ...entry, taskId: "task-rejected" })),
    execution: null,
  };
}

function incompleteSource(): ReportSource {
  const source = approvedSource();
  return {
    task: {
      ...source.task,
      id: "task-incomplete",
      status: "coordinating",
      riskScore: undefined,
      riskDecision: undefined,
      executionTxHash: undefined,
      executionLedger: undefined,
      finalSummary: undefined,
    },
    events: source.events.slice(0, 2).map((entry) => ({
      ...entry,
      taskId: "task-incomplete",
    })),
    execution: null,
  };
}

test("approved run round-trips through serialize and parse", () => {
  const report = buildTaskReport(approvedSource(), { generatedAt: FIXED_NOW });
  const parsed = parseTaskReport(serializeTaskReport(report));

  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.deepEqual(parsed.report, report);
  assert.equal(report.schema, REPORT_SCHEMA);
  assert.equal(report.version, REPORT_VERSION);
  assert.equal(report.decision.outcome, "approved");
  assert.equal(report.receipt?.txHash, TX_HASH);
  assert.deepEqual(report.outcome.missing, []);
});

test("export is deterministic for the same run and timestamp", () => {
  const first = serializeTaskReport(
    buildTaskReport(approvedSource(), { generatedAt: FIXED_NOW })
  );
  const second = serializeTaskReport(
    buildTaskReport(approvedSource(), { generatedAt: FIXED_NOW })
  );
  assert.equal(first, second);
});

test("events are ordered by timestamp then id", () => {
  const report = buildTaskReport(approvedSource(), { generatedAt: FIXED_NOW });
  assert.deepEqual(
    report.events.map((entry) => entry.id),
    ["evt-01", "evt-02", "evt-03", "evt-04"]
  );
});

test("export omits prompts, provider payloads and transport identifiers", () => {
  const report = buildTaskReport(approvedSource(), { generatedAt: FIXED_NOW });
  const serialized = serializeTaskReport(report);

  assert.equal("prompt" in report.task, false);
  assert.equal(serialized.includes("RAW_PROMPT_MARKER"), false);
  assert.equal(serialized.includes("PROVIDER_PAYLOAD_BODY"), false);
  assert.equal(serialized.includes("peer-from-identifier"), false);
  assert.equal(serialized.includes("peer-to-identifier"), false);
  assert.ok(report.redaction.omitted.includes("task.prompt"));
  assert.ok(
    report.redaction.omitted.includes("events[].data (provider payloads)")
  );
});

test("secret-shaped values are redacted from free text", () => {
  const report = buildTaskReport(approvedSource(), { generatedAt: FIXED_NOW });
  const serialized = serializeTaskReport(report);

  assert.equal(serialized.includes(SECRET_SEED), false);
  assert.equal(serialized.includes(API_KEY), false);
  assert.equal(serialized.includes("Bearer abcdef123456"), false);
  assert.ok(serialized.includes("[redacted"));
  // The receipt keeps the public chain hash even though event text is redacted.
  assert.equal(report.receipt?.txHash, TX_HASH);
  const confirmed = report.events.find((entry) => entry.id === "evt-04");
  assert.equal(confirmed?.summary?.includes(TX_HASH), false);
});

test("rejected run explains the missing receipt", () => {
  const report = buildTaskReport(rejectedSource(), { generatedAt: FIXED_NOW });
  assert.equal(report.receipt, null);
  assert.equal(report.decision.outcome, "rejected");
  assert.ok(
    report.outcome.missing.some((item) => item.includes("rejected the run"))
  );
});

test("failed and incomplete runs explain what is unavailable", () => {
  const incomplete = incompleteSource();
  const failed = buildTaskReport(
    { ...incomplete, task: { ...incomplete.task, status: "failed" } },
    { generatedAt: FIXED_NOW }
  );
  assert.ok(failed.outcome.missing.some((item) => item.includes("failed before completion")));
  assert.ok(failed.outcome.missing.some((item) => item.includes("No risk decision")));
  assert.ok(failed.outcome.missing.some((item) => item.includes("No Stellar transaction receipt")));

  const pending = buildTaskReport(incomplete, { generatedAt: FIXED_NOW });
  assert.ok(pending.outcome.missing.some((item) => item.includes("has not finished")));
  assert.equal(pending.outcome.completedAt, null);
});

test("event count is bounded to the most recent entries", () => {
  const report = buildTaskReport(approvedSource(), {
    generatedAt: FIXED_NOW,
    maxEvents: 2,
  });
  assert.deepEqual(
    report.events.map((entry) => entry.id),
    ["evt-03", "evt-04"]
  );
  assert.ok(
    report.outcome.missing.some((item) => item.includes("2 older event(s) were omitted"))
  );
});

test("malformed reports are rejected with a precise code", () => {
  const empty = parseTaskReport("");
  assert.equal(empty.ok, false);
  if (!empty.ok) assert.equal(empty.error.code, "invalid_json");

  const notJson = parseTaskReport("{not json");
  assert.equal(notJson.ok, false);
  if (!notJson.ok) assert.equal(notJson.error.code, "invalid_json");

  const notObject = parseTaskReport("[]");
  assert.equal(notObject.ok, false);
  if (!notObject.ok) assert.equal(notObject.error.code, "invalid_json");

  const wrongSchema = parseTaskReport(JSON.stringify({ schema: "other", version: 1 }));
  assert.equal(wrongSchema.ok, false);
  if (!wrongSchema.ok) assert.equal(wrongSchema.error.code, "invalid_schema");
});

test("unexpected or missing versions are rejected", () => {
  const report = buildTaskReport(approvedSource(), { generatedAt: FIXED_NOW });

  const future = parseTaskReport(JSON.stringify({ ...report, version: 2 }));
  assert.equal(future.ok, false);
  if (!future.ok) {
    assert.equal(future.error.code, "unsupported_version");
    assert.match(future.error.message, /version 2/);
  }

  const missing = parseTaskReport(
    JSON.stringify({ ...report, version: undefined })
  );
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.equal(missing.error.code, "invalid_schema");
});

test("schema violations list the offending fields", () => {
  const report = buildTaskReport(approvedSource(), { generatedAt: FIXED_NOW });
  const broken = {
    ...report,
    events: [{ ...report.events[0], type: "not.an.event" }],
  };
  const parsed = parseTaskReport(JSON.stringify(broken));
  assert.equal(parsed.ok, false);
  if (!parsed.ok) {
    assert.equal(parsed.error.code, "invalid_schema");
    assert.ok(parsed.error.issues?.some((issue) => issue.startsWith("events.0.type")));
  }
});

test("oversized reports and event lists are rejected", () => {
  const oversized = parseTaskReport("x".repeat(MAX_REPORT_BYTES + 1));
  assert.equal(oversized.ok, false);
  if (!oversized.ok) assert.equal(oversized.error.code, "too_large");

  const report = buildTaskReport(approvedSource(), { generatedAt: FIXED_NOW });
  const tooManyEvents = {
    ...report,
    events: Array.from({ length: MAX_REPORT_EVENTS + 1 }, (_, index) => ({
      ...report.events[0],
      id: `bulk-${index}`,
    })),
  };
  const parsed = parseTaskReport(JSON.stringify(tooManyEvents));
  assert.equal(parsed.ok, false);
  if (!parsed.ok) assert.equal(parsed.error.code, "invalid_schema");
});

test("arbitrary text stays literal data in the exported report", () => {
  const source = approvedSource();
  const title = '<img src=x onerror=alert("x")> & <script>alert(1)</script>';
  const report = buildTaskReport(
    { ...source, task: { ...source.task, title } },
    { generatedAt: FIXED_NOW }
  );

  assert.equal(report.task.title, title);
  assert.equal(JSON.parse(serializeTaskReport(report)).task.title, title);
});

test("redactText keeps arbitrary text literal and strips control characters", () => {
  const arbitrary = '<script>alert("x")</script> & <img src=x onerror=alert(1)>';
  assert.equal(redactText(arbitrary), arbitrary);
  assert.equal(redactText("a\u0000b\u001bc"), "a b c");
  assert.equal(redactText("a".repeat(50), 10).length, 10);
  assert.equal(redactText(""), "");
  assert.equal(redactText(SECRET_SEED), "[redacted-secret-seed]");
  assert.equal(redactText(`api_key=${API_KEY}`), "api_key=[redacted]");
});
