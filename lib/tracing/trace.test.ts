import assert from "node:assert/strict";
import test from "node:test";
import {
  buildDurationBreakdown,
  collectTraces,
  createTraceLogger,
  deriveTraceContext,
  formatDuration,
  redactText,
  redactValue,
  sanitizeTraceRecord,
  TraceRecorder,
  type TraceRecord,
} from "./trace";

const STELLAR_SEED = `S${"A".repeat(55)}`;

function makeClock(start = 1_700_000_000_000) {
  let now = start;
  return {
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

function makeIds(prefix = "trace-") {
  let next = 0;
  return () => `${prefix}${++next}`;
}

test("keeps interleaved task spans separate", () => {
  const clock = makeClock();
  const recorder = new TraceRecorder({
    now: clock.now,
    newTraceId: makeIds(),
  });

  const taskA = recorder.start({ taskId: "task-a", stage: "research" });
  clock.advance(10);
  const taskB = recorder.start({ taskId: "task-b", stage: "research" });
  clock.advance(5);
  recorder.succeed(taskB.context);
  clock.advance(5);
  recorder.succeed(taskA.context);

  const breakdownA = buildDurationBreakdown(
    recorder.recordsFor("task-a"),
    "task-a"
  );
  const breakdownB = buildDurationBreakdown(
    recorder.recordsFor("task-b"),
    "task-b"
  );

  assert.equal(breakdownA.stages.length, 1);
  assert.equal(breakdownA.stages[0].stage, "research");
  assert.equal(breakdownA.stages[0].totalElapsedMs, 20);
  assert.equal(breakdownB.stages[0].totalElapsedMs, 5);
  assert.ok(breakdownA.records.every((record) => record.taskId === "task-a"));
  assert.ok(breakdownB.records.every((record) => record.taskId === "task-b"));
});

test("counts retries as increasing attempts per task and stage", () => {
  const clock = makeClock();
  const recorder = new TraceRecorder({
    now: clock.now,
    newTraceId: makeIds(),
  });

  const first = recorder.start({ taskId: "task-r", stage: "risk" });
  clock.advance(10);
  recorder.fail(first.context, "upstream timeout");
  const second = recorder.start({ taskId: "task-r", stage: "risk" });
  clock.advance(30);
  recorder.succeed(second.context);

  assert.equal(first.context.attempt, 1);
  assert.equal(second.context.attempt, 2);

  const breakdown = buildDurationBreakdown(
    recorder.recordsFor("task-r"),
    "task-r"
  );
  const stage = breakdown.stages[0];
  assert.equal(stage.attempts, 2);
  assert.equal(stage.completed, 2);
  assert.equal(stage.totalElapsedMs, 40);
  assert.equal(stage.averageElapsedMs, 20);
  assert.equal(stage.failed, true);
  assert.equal(stage.lastOutcome, "succeeded");
});

test("records failed stage outcomes with elapsed time", () => {
  const clock = makeClock();
  const recorder = new TraceRecorder({
    now: clock.now,
    newTraceId: makeIds(),
  });

  const span = recorder.start({ taskId: "task-f", stage: "execution" });
  clock.advance(7);
  const failed = recorder.fail(span.context, "Stellar submission rejected");

  assert.equal(failed.outcome, "failed");
  assert.equal(failed.elapsedMs, 7);

  const breakdown = buildDurationBreakdown(
    recorder.recordsFor("task-f"),
    "task-f"
  );
  assert.equal(breakdown.failed, true);
  assert.equal(breakdown.stages[0].lastOutcome, "failed");
  assert.equal(breakdown.stages[0].totalElapsedMs, 7);
});

test("surfaces missing end events as incomplete without inflating durations", () => {
  const clock = makeClock();
  const recorder = new TraceRecorder({
    now: clock.now,
    newTraceId: makeIds(),
  });

  recorder.start({ taskId: "task-m", stage: "settlement" });
  clock.advance(50);

  const breakdown = buildDurationBreakdown(
    recorder.recordsFor("task-m"),
    "task-m"
  );
  assert.equal(breakdown.stages.length, 1);
  assert.equal(breakdown.stages[0].incomplete, true);
  assert.equal(breakdown.stages[0].completed, 0);
  assert.equal(breakdown.stages[0].totalElapsedMs, 0);
  assert.equal(breakdown.incomplete, true);
  assert.equal(breakdown.totalElapsedMs, 0);
});

test("records a rejected stage without treating it as a failure", () => {
  const clock = makeClock();
  const recorder = new TraceRecorder({
    now: clock.now,
    newTraceId: makeIds(),
  });

  const span = recorder.start({ taskId: "task-x", stage: "risk" });
  clock.advance(4);
  const rejected = recorder.end(span.context, "rejected", "policy declined");

  assert.equal(rejected.outcome, "rejected");
  const breakdown = buildDurationBreakdown(
    recorder.recordsFor("task-x"),
    "task-x"
  );
  assert.equal(breakdown.rejected, true);
  assert.equal(breakdown.failed, false);
  assert.equal(breakdown.stages[0].lastOutcome, "rejected");
});

test("collapses a started placeholder into its completion", () => {
  const clock = makeClock();
  const recorder = new TraceRecorder({
    now: clock.now,
    newTraceId: makeIds(),
  });

  const span = recorder.start({ taskId: "task-d", stage: "research" });
  clock.advance(5);
  recorder.succeed(span.context);

  const records = recorder.recordsFor("task-d");
  assert.equal(records.length, 1);
  assert.equal(records[0].outcome, "succeeded");
  assert.equal(records[0].elapsedMs, 5);
});

test("redacts secrets and provider bodies from free-form telemetry", () => {
  const apiKey = "sk-ant-1234567890abcdef";
  const input = [
    "prompt=swap all XLM",
    `seed ${STELLAR_SEED}`,
    `key ${apiKey}`,
    "Bearer abc.def.ghi",
    "token=super-secret-value",
  ].join("; ");

  const output = redactText(input);
  assert.equal(output.includes(STELLAR_SEED), false);
  assert.equal(output.includes(apiKey), false);
  assert.equal(output.includes("abc.def.ghi"), false);
  assert.equal(output.includes("super-secret-value"), false);
  assert.match(output, /redacted/);
});

test("deep-redacts sensitive object keys while keeping safe values", () => {
  const redacted = redactValue({
    prompt: "private instructions",
    findings: { token: "ABC" },
    nested: { apiKey: "sk-live-123456789", safe: "ok" },
    list: ["sk-abcdefghijkl"],
  }) as Record<string, unknown>;

  assert.equal(redacted.prompt, "[redacted]");
  assert.equal(redacted.findings, "[redacted]");
  assert.equal(
    (redacted.nested as Record<string, unknown>).apiKey,
    "[redacted]"
  );
  assert.equal((redacted.nested as Record<string, unknown>).safe, "ok");
  assert.equal((redacted.list as string[])[0], "[redacted-token]");
});

test("sanitizes records so only telemetry fields survive", () => {
  const record = {
    traceId: "trace-safe",
    taskId: "task-s",
    stage: "research",
    attempt: 1,
    startedAt: new Date(0).toISOString(),
    outcome: "succeeded",
    endedAt: new Date(10).toISOString(),
    elapsedMs: 10,
    detail: `completed with ${STELLAR_SEED}`,
    prompt: "do not log this prompt",
    data: { providerBody: "raw model output" },
  } as unknown as TraceRecord;

  const safe = sanitizeTraceRecord(record);
  assert.equal("prompt" in safe, false);
  assert.equal("data" in safe, false);
  assert.equal(safe.detail?.includes(STELLAR_SEED), false);
  assert.equal(safe.elapsedMs, 10);
});

test("writes deterministic structured JSON lines without secrets", () => {
  const clock = makeClock();
  const lines: string[] = [];
  const recorder = new TraceRecorder({
    now: clock.now,
    newTraceId: makeIds(),
    logger: createTraceLogger((line) => lines.push(line)),
  });

  const span = recorder.start({
    taskId: "task-log",
    stage: "research",
    agent: "research-alpha",
    transport: "axl",
  });
  clock.advance(42);
  recorder.succeed(span.context, `seed ${STELLAR_SEED}`);

  assert.equal(lines.length, 2);
  const started = JSON.parse(lines[0]) as Record<string, unknown>;
  const finished = JSON.parse(lines[1]) as Record<string, unknown>;

  assert.equal(started.type, "trace");
  assert.equal(started.taskId, "task-log");
  assert.equal(started.stage, "research");
  assert.equal(started.attempt, 1);
  assert.equal(started.outcome, "started");
  assert.equal(finished.outcome, "succeeded");
  assert.equal(finished.elapsedMs, 42);
  assert.equal(finished.transport, "axl");
  assert.equal(finished.startedAt, started.startedAt);
  assert.equal(lines.join("\n").includes(STELLAR_SEED), false);
});

test("collects deduped traces carried on coordination events", () => {
  const clock = makeClock();
  const recorder = new TraceRecorder({
    now: clock.now,
    newTraceId: makeIds(),
  });

  const span = recorder.start({ taskId: "task-e", stage: "risk" });
  clock.advance(9);
  const completed = recorder.succeed(span.context);

  const traces = collectTraces([
    { trace: span.record },
    {},
    { trace: completed },
  ]);
  assert.equal(traces.length, 1);
  assert.equal(traces[0].outcome, "succeeded");
  assert.equal(traces[0].elapsedMs, 9);
});

test("derives a child correlation for forwarded AXL requests", () => {
  const clock = makeClock();
  const parent = {
    traceId: "trace-parent",
    taskId: "task-forward",
    stage: "research" as const,
    attempt: 1,
    startedAt: new Date(clock.now()).toISOString(),
  };

  clock.advance(12);
  const child = deriveTraceContext(parent, "risk", {
    attempt: 2,
    now: clock.now,
  });

  assert.equal(child.taskId, parent.taskId);
  assert.equal(child.stage, "risk");
  assert.equal(child.attempt, 2);
  assert.equal(child.parentTraceId, parent.traceId);
  assert.equal(child.traceId, "trace-parent.risk.2");
});

test("formats durations for the detail view", () => {
  assert.equal(formatDuration(0), "0 ms");
  assert.equal(formatDuration(250), "250 ms");
  assert.equal(formatDuration(1500), "1.50 s");
  assert.equal(formatDuration(65_000), "1m 5s");
});
