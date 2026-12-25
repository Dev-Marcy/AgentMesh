import assert from "node:assert/strict";
import test from "node:test";
import type { CoordinationEvent, Task } from "@/lib/types";
import { applyEvent, projectTask, type TaskSnapshot } from "./projection";

const submitted: Task = {
  id: "t1",
  title: "Title",
  prompt: "A prompt long enough",
  category: "research",
  status: "submitted",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  participants: [],
};
const start = (): TaskSnapshot => ({ task: structuredClone(submitted), events: [], execution: null });

let n = 0;
function event(type: CoordinationEvent["type"], extra: Partial<CoordinationEvent> = {}): CoordinationEvent {
  n += 1;
  return { id: `e${n}`, taskId: "t1", type, layer: "system", timestamp: `2026-01-01T00:00:${String(n).padStart(2, "0")}.000Z`, ...extra };
}

const receipt = { operationId: "op", txHash: "abc", ledger: 7, feeCharged: "400", logs: ["paid"] };
const progress = [
  event("discovery.completed", { fromAgent: "orchestrator" }),
  event("skill.invoked", { skill: "analyze_token" }),
  event("skill.responded", { fromAgent: "research-alpha", skill: "analyze_token", data: {} }),
  event("skill.invoked", { skill: "score_risk" }),
  event("skill.responded", { fromAgent: "risk-sentinel", skill: "score_risk", data: { risk_score: 8, decision: "approved", rationale: "fine" } }),
  event("execution.requested", { fromAgent: "execution-node" }),
];
const success = [
  ...progress,
  event("execution.confirmed", { fromAgent: "execution-node", data: receipt }),
  event("audit.recorded", { data: { auditKey: "audit.t1" }, payloadPreview: "something else entirely" }),
  event("task.completed", { data: { auditKey: "audit.t1", txHash: "abc", ledger: 7 } }),
];
const failure = [...progress, event("execution.failed", { data: { reason: "tx_bad_seq" }, payloadPreview: "shown to people" })];
const rejected = [
  ...progress.slice(0, 4),
  event("skill.responded", { fromAgent: "risk-sentinel", skill: "score_risk", data: { risk_score: 2, decision: "rejected" } }),
  event("task.completed"),
];
const late = [
  ...failure,
  event("skill.invoked", { skill: "score_risk" }),
  event("skill.responded", { fromAgent: "late-agent", skill: "score_risk", data: { risk_score: 1, decision: "rejected" } }),
  event("execution.requested"),
  event("task.completed"),
];
const incomplete = [event("skill.responded", { skill: "score_risk" }), event("execution.confirmed"), event("audit.recorded")];
const duplicated = success.flatMap((e) => [e, e]);

const fixtures = { success, failure, rejected, late, incomplete, duplicated };

for (const [name, events] of Object.entries(fixtures)) {
  test(`${name}: live updates and replay agree after every prefix`, () => {
    let server = start();
    events.forEach((next, index) => {
      server = applyEvent(server, next);
      const seen = events.slice(0, index + 1);
      // The page holds a polled snapshot of any age and a stream that replays from the start.
      for (let polled = 0; polled <= seen.length; polled += 1) {
        const browser = projectTask(projectTask(start(), seen.slice(0, polled)), seen);
        assert.deepEqual(browser, server, `prefix ${index + 1}, polled ${polled}`);
      }
    });
  });
}

test("a settled task carries its receipt, risk outcome and participants", () => {
  const { task, execution, events } = projectTask(start(), duplicated);
  assert.equal(events.length, success.length);
  assert.equal(task.status, "execution-complete");
  assert.equal(task.riskDecision, "approved");
  assert.equal(task.auditKey, "audit.t1");
  assert.equal(task.executionLedger, 7);
  assert.equal(execution?.txHash, "abc");
  assert.deepEqual(task.participants, ["orchestrator", "research-alpha", "risk-sentinel", "execution-node"]);
});

test("late progress cannot undo a failure", () => {
  const { task } = projectTask(start(), late);
  assert.equal(task.status, "failed");
  assert.equal(task.failureReason, "tx_bad_seq");
  assert.equal(task.riskDecision, "approved");
  assert.equal(task.riskScore, 8);
});

test("a receipt arriving after a timeout records the settlement", () => {
  const { task, execution } = projectTask(start(), [...failure, event("execution.confirmed", { data: receipt })]);
  assert.equal(task.status, "execution-complete");
  assert.equal(task.failureReason, undefined);
  assert.equal(execution?.txHash, "abc");
});

test("applying an event changes neither the input nor another task", () => {
  const before = start();
  applyEvent(before, success[0]);
  assert.deepEqual(before, start());
  assert.equal(applyEvent(before, event("execution.failed", { taskId: "other" })), before);
});
