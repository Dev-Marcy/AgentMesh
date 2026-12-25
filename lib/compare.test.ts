import assert from "node:assert/strict";
import test from "node:test";
import {
  buildComparison,
  loadTaskRecord,
  type ComparisonResult,
  type ComparisonStage,
  type LoadedTaskRecord,
  type TaskRecord,
} from "./compare";
import type {
  CoordinationEvent,
  ExecutionResult,
  Task,
} from "./types";

const TX_HASH =
  "3892b4b5cc4f08d7c093a61ee5411e0712a3ea3a8725ba40ad85d78c7e2eb063";

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: "approved1",
    title: "Approve XLM Testnet payment",
    prompt: "Evaluate the configured one-off XLM payment on Stellar Testnet.",
    category: "execution-request",
    status: "execution-complete",
    createdAt: "2026-12-23T10:00:00.000Z",
    updatedAt: "2026-12-23T10:01:00.000Z",
    participants: ["research-alpha", "risk-sentinel", "execution-node"],
    riskScore: 7.2,
    riskDecision: "approved",
    executionTxHash: TX_HASH,
    executionLedger: 1234567,
    auditKey: "audit.approv",
    finalSummary: "Approved after risk policy review.",
    ...overrides,
  };
}

function makeEvent(
  id: string,
  type: CoordinationEvent["type"],
  overrides: Partial<CoordinationEvent> = {}
): CoordinationEvent {
  return {
    id,
    taskId: "approved1",
    type,
    timestamp: "2026-12-23T10:00:30.000Z",
    layer: "gensyn",
    ...overrides,
  };
}

function approvedRecord(): TaskRecord {
  const task = makeTask();
  const execution: ExecutionResult = {
    taskId: task.id,
    operationId: "audit.approv",
    status: "succeeded",
    txHash: TX_HASH,
    ledger: 1234567,
    feeCharged: "100",
    chain: "stellar-testnet",
    startedAt: "2026-12-23T10:00:40.000Z",
    completedAt: "2026-12-23T10:00:45.000Z",
    logs: ["Horizon accepted the transaction"],
  };
  const events: CoordinationEvent[] = [
    makeEvent("a1", "task.submitted", { layer: "system" }),
    makeEvent("a2", "skill.invoked", {
      fromAgent: "orchestrator",
      toAgent: "research-alpha",
      skill: "analyze_token",
    }),
    makeEvent("a3", "skill.responded", {
      fromAgent: "research-alpha",
      skill: "analyze_token",
      data: {
        token: "XLM",
        pair: "XLM/USDC",
        liquidity: "deep",
        volatility24h: "1.8%",
        sentiment: "bullish",
        summary: "Liquidity and volume are healthy.",
        findings: ["Reserves are healthy", "Volume is steady"],
      },
    }),
    makeEvent("a4", "skill.responded", {
      fromAgent: "risk-sentinel",
      skill: "score_risk",
      data: {
        risk_score: 7.2,
        decision: "approved",
        threshold: 6,
        rationale: "Score is above the approval threshold.",
        factors: ["Deep liquidity", "Steady volume"],
      },
    }),
    makeEvent("a5", "execution.confirmed", {
      fromAgent: "execution-node",
      layer: "stellar",
      data: {
        operationId: "audit.approv",
        txHash: TX_HASH,
        ledger: 1234567,
        feeCharged: "100",
        logs: [],
      },
    }),
    makeEvent("a6", "audit.recorded", {
      fromAgent: "execution-node",
      layer: "stellar",
      payloadPreview: "audit.approv recorded with SHA-256 digest",
      data: { auditKey: "audit.approv", txHash: TX_HASH },
    }),
    makeEvent("a7", "task.completed", {
      layer: "system",
      payloadPreview: "Stellar Testnet execution pipeline complete",
      data: { auditKey: "audit.approv", txHash: TX_HASH, ledger: 1234567 },
    }),
  ];
  return { task, events, execution };
}

function rejectedRecord(): TaskRecord {
  const task = makeTask({
    id: "rejected1",
    title: "Reject risky XLM Testnet payment",
    riskScore: 3.4,
    riskDecision: "rejected",
    executionTxHash: undefined,
    executionLedger: undefined,
    auditKey: undefined,
    finalSummary: "Rejected because the score is below threshold.",
  });
  const events: CoordinationEvent[] = [
    makeEvent("r1", "task.submitted", { taskId: task.id, layer: "system" }),
    makeEvent("r2", "skill.responded", {
      taskId: task.id,
      fromAgent: "research-alpha",
      skill: "analyze_token",
      data: {
        token: "XLM",
        pair: "XLM/USDC",
        liquidity: "thin",
        volatility24h: "1.8%",
        sentiment: "bearish",
        summary: "Liquidity is thin and volatility is elevated.",
        findings: ["Thin order book", "Volume is fading"],
      },
    }),
    makeEvent("r3", "skill.responded", {
      taskId: task.id,
      fromAgent: "risk-sentinel",
      skill: "score_risk",
      data: {
        risk_score: 3.4,
        decision: "rejected",
        threshold: 6,
        rationale: "Rejected because the score is below threshold.",
        factors: ["Thin liquidity", "Elevated volatility"],
      },
    }),
    makeEvent("r4", "execution.failed", {
      taskId: task.id,
      fromAgent: "risk-sentinel",
      layer: "stellar",
      payloadPreview: "Risk rejected (score 3.4/10)",
    }),
    makeEvent("r5", "task.completed", {
      taskId: task.id,
      layer: "system",
      payloadPreview: "Task completed without settlement: risk policy rejected it",
    }),
  ];
  return { task, events, execution: null };
}

function ok(record: TaskRecord): LoadedTaskRecord {
  return { status: "ok", record };
}

function stage(result: ComparisonResult, key: string): ComparisonStage {
  const found = result.stages.find((entry) => entry.key === key);
  assert.ok(found, `missing comparison stage ${key}`);
  return found;
}

function row(result: ComparisonResult, stageKey: string, rowKey: string) {
  const found = stage(result, stageKey).rows.find(
    (entry) => entry.key === rowKey
  );
  assert.ok(found, `missing comparison row ${stageKey}.${rowKey}`);
  return found;
}

test("compares approved and rejected runs stage by stage", () => {
  const result = buildComparison(ok(approvedRecord()), ok(rejectedRecord()));

  assert.ok(result.changedFields > 0);
  assert.equal(result.totalFields, result.stages.reduce((sum, s) => sum + s.rows.length, 0));

  const researchToken = row(result, "research", "token");
  assert.equal(researchToken.changed, false);
  assert.equal(researchToken.left.value, "XLM");
  assert.equal(researchToken.right.value, "XLM");

  const sentiment = row(result, "research", "sentiment");
  assert.equal(sentiment.changed, true);
  assert.equal(sentiment.left.value, "bullish");
  assert.equal(sentiment.right.value, "bearish");

  const decision = row(result, "risk", "decision");
  assert.equal(decision.changed, true);
  assert.equal(decision.left.value, "approved");
  assert.equal(decision.right.value, "rejected");

  const settlement = row(result, "outcome", "settlement");
  assert.equal(settlement.changed, true);
  assert.equal(settlement.left.value, "Approved — settled on Stellar Testnet");
  assert.equal(settlement.right.value, "Rejected — no payment sent");

  const txHash = row(result, "transaction", "txHash");
  assert.equal(txHash.changed, true);
  assert.equal(txHash.left.value, TX_HASH);
  assert.equal(txHash.right.status, "missing");
  assert.match(txHash.right.hint ?? "", /rejected runs send no payment/);
});

test("aligns records regardless of participant or list order", () => {
  const base = approvedRecord();
  const reordered = approvedRecord();
  reordered.task.participants = [
    "execution-node",
    "research-alpha",
    "risk-sentinel",
  ];
  const researchEvent = reordered.events[2];
  const findings = researchEvent.data?.findings;
  assert.ok(Array.isArray(findings));
  researchEvent.data = {
    ...(researchEvent.data ?? {}),
    findings: [...findings].reverse(),
  };

  const result = buildComparison(ok(base), ok(reordered));
  assert.equal(result.changedFields, 0);

  const participants = row(result, "outcome", "participants");
  assert.equal(participants.changed, false);
  assert.deepEqual(participants.left.value, [
    "execution-node",
    "research-alpha",
    "risk-sentinel",
  ]);
  assert.deepEqual(participants.right.value, [
    "execution-node",
    "research-alpha",
    "risk-sentinel",
  ]);
});

test("reports a missing receipt without crashing or flagging a change", () => {
  const record = approvedRecord();
  record.execution = null;
  record.task.executionTxHash = undefined;
  record.task.executionLedger = undefined;
  record.task.auditKey = undefined;
  record.events = record.events
    .filter(
      (event) =>
        event.type !== "execution.confirmed" && event.type !== "audit.recorded"
    )
    .map((event) =>
      event.type === "task.completed"
        ? { ...event, data: undefined, payloadPreview: "Task completed without a receipt" }
        : event
    );

  const result = buildComparison(ok(record), ok(record));
  assert.equal(result.changedFields, 0);

  const transaction = stage(result, "transaction");
  assert.match(transaction.rows[0].left.hint ?? "", /Receipt missing/);
  assert.match(transaction.noteLeft ?? "", /incomplete/);

  const txHash = row(result, "transaction", "txHash");
  assert.equal(txHash.left.status, "missing");
  assert.match(txHash.left.hint ?? "", /Receipt missing for completed task/);

  const settlement = row(result, "outcome", "settlement");
  assert.equal(
    settlement.left.value,
    "Approved — settlement pending or incomplete"
  );
});

test("marks incomplete stages as missing while keeping present stages aligned", () => {
  const partial = approvedRecord();
  partial.task.id = "partial1";
  partial.task.status = "coordinating";
  partial.task.riskScore = undefined;
  partial.task.riskDecision = undefined;
  partial.task.finalSummary = undefined;
  partial.task.executionTxHash = undefined;
  partial.task.executionLedger = undefined;
  partial.task.auditKey = undefined;
  partial.task.participants = ["research-alpha"];
  partial.execution = null;
  partial.events = [
    makeEvent("p1", "task.submitted", { taskId: "partial1", layer: "system" }),
    makeEvent("p2", "skill.invoked", {
      taskId: "partial1",
      fromAgent: "orchestrator",
      toAgent: "research-alpha",
      skill: "analyze_token",
    }),
  ];

  const result = buildComparison(ok(approvedRecord()), ok(partial));

  const researchNote = stage(result, "research").noteRight ?? "";
  assert.match(researchNote, /not reached/);
  assert.match(stage(result, "risk").noteRight ?? "", /not reached/);
  assert.match(stage(result, "outcome").noteRight ?? "", /incomplete/);
  assert.match(stage(result, "transaction").noteRight ?? "", /not reached/);

  const researchFindings = row(result, "research", "findings");
  assert.equal(researchFindings.changed, true);
  assert.equal(researchFindings.right.status, "missing");
  assert.equal(researchFindings.right.hint, "Stage not reached");

  const decision = row(result, "risk", "decision");
  assert.equal(decision.right.status, "missing");
  assert.equal(decision.right.hint, "Stage not reached");

  const settlement = row(result, "outcome", "settlement");
  assert.equal(settlement.right.status, "missing");
  assert.equal(settlement.right.hint, "Outcome not recorded");
});

test("handles denied and missing task records without flagging changes", () => {
  const denied = buildComparison(ok(approvedRecord()), {
    status: "denied",
    message: "Access to this task was denied.",
  });

  assert.equal(denied.changedFields, 0);
  assert.ok(denied.totalFields > 0);
  for (const comparisonStage of denied.stages) {
    assert.equal(
      comparisonStage.noteRight,
      "Access to this task was denied."
    );
    for (const entry of comparisonStage.rows) {
      assert.equal(entry.right.status, "unavailable");
      assert.equal(entry.right.value, null);
      assert.equal(entry.changed, false);
    }
  }
  assert.equal(row(denied, "outcome", "settlement").left.status, "present");

  const missing = buildComparison(
    { status: "missing", message: "Task not found." },
    { status: "missing", message: "Task not found." }
  );
  assert.equal(missing.changedFields, 0);
  assert.ok(missing.totalFields > 0);
  for (const comparisonStage of missing.stages) {
    assert.equal(comparisonStage.noteLeft, "Task not found.");
    assert.equal(comparisonStage.noteRight, "Task not found.");
    for (const entry of comparisonStage.rows) {
      assert.equal(entry.left.status, "unavailable");
      assert.equal(entry.right.status, "unavailable");
      assert.equal(entry.changed, false);
    }
  }
});

type FetchCall = { url: string; method: string };

function fakeFetch(
  handler: (url: string, init?: RequestInit) => Promise<unknown>
): { fetchImpl: (url: string, init?: RequestInit) => Promise<Pick<Response, "ok" | "status" | "json">>; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  return {
    calls,
    fetchImpl: async (url: string, init?: RequestInit) => {
      calls.push({ url, method: String(init?.method ?? "GET") });
      return (await handler(url, init)) as Pick<Response, "ok" | "status" | "json">;
    },
  };
}

function response(status: number, body: unknown, jsonError = false) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => {
      if (jsonError) throw new SyntaxError("Unexpected token");
      return body;
    },
  };
}

test("loadTaskRecord maps missing, denied, and unavailable responses", async () => {
  const previousFetch = globalThis.fetch;
  let mutationCalls = 0;
  globalThis.fetch = (async () => {
    mutationCalls += 1;
    throw new Error("network access is not allowed in this test");
  }) as typeof fetch;

  try {
    const cases: Array<[string, ReturnType<typeof response>, string]> = [
      ["missing-id", response(404, { error: "not_found" }), "missing"],
      ["denied-id", response(403, { error: "denied" }), "denied"],
      ["unauthorized-id", response(401, { error: "denied" }), "denied"],
      ["broken-id", response(500, { error: "boom" }), "unavailable"],
      ["bad-json-id", response(200, null, true), "unavailable"],
      ["bad-body-id", response(200, { task: { id: "x" } }), "unavailable"],
    ];

    for (const [id, result, expected] of cases) {
      const fake = fakeFetch(async () => result);
      const loaded = await loadTaskRecord(id, fake.fetchImpl);
      assert.equal(loaded.status, expected);
      assert.deepEqual(fake.calls, [
        { url: `/api/tasks/${id}`, method: "GET" },
      ]);
    }

    const throwing = fakeFetch(async () => {
      throw new Error("offline");
    });
    const unreachable = await loadTaskRecord("offline-id", throwing.fetchImpl);
    assert.equal(unreachable.status, "unavailable");

    const blank = fakeFetch(async () => response(200, {}));
    assert.equal((await loadTaskRecord("   ", blank.fetchImpl)).status, "missing");
    assert.equal(blank.calls.length, 0);

    const special = fakeFetch(async () => response(200, approvedRecord()));
    const loaded = await loadTaskRecord("../a b", special.fetchImpl);
    assert.equal(loaded.status, "ok");
    assert.deepEqual(special.calls, [
      { url: "/api/tasks/..%2Fa%20b", method: "GET" },
    ]);

    assert.equal(mutationCalls, 0);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("comparison only issues read-only GET requests and never execution requests", async () => {
  const records = [approvedRecord(), rejectedRecord()];
  const fake = fakeFetch(async (url) => {
    const record = records.find((entry) =>
      url.endsWith(`/${entry.task.id}`)
    );
    return response(200, record);
  });

  const left = await loadTaskRecord("approved1", fake.fetchImpl);
  const right = await loadTaskRecord("rejected1", fake.fetchImpl);
  const result = buildComparison(left, right);

  assert.ok(result.changedFields > 0);
  assert.equal(fake.calls.length, 2);
  for (const call of fake.calls) {
    assert.equal(call.method, "GET");
    assert.match(call.url, /^\/api\/tasks\/[^/]+$/);
    assert.doesNotMatch(call.url, /stream|events|topology/);
  }
});
