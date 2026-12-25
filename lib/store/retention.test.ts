import assert from "node:assert/strict";
import { test } from "node:test";
import { archiveRecord, findEligible, type ArchivableRecord } from "./retention";

const now = new Date("2026-12-23T00:00:00Z");
function record(status: string, updatedAt: string, archivedAt?: string): ArchivableRecord {
  return {
    task: {
      id: "t", title: "Task", prompt: "Prompt text", category: "research",
      status: status as never, createdAt: updatedAt, updatedAt,
      participants: [], executionTxHash: "abc", archivedAt,
    },
    events: [{
      id: "e1", taskId: "t", type: "task.completed", timestamp: updatedAt,
      layer: "system", payloadPreview: "verbose", data: { big: "payload" },
    }],
    execution: null,
  };
}

test("mixed ages: only old terminal tasks are eligible", () => {
  const records = {
    old: record("execution-complete", "2026-11-01T00:00:00Z"),
    recent: record("execution-complete", "2026-12-20T00:00:00Z"),
    active: record("coordinating", "2026-11-01T00:00:00Z"),
    failedOld: record("failed", "2026-11-01T00:00:00Z"),
  };
  assert.deepEqual(findEligible(records, now, 30), ["failedOld", "old"]);
});

test("exact cutoff boundary is eligible, one ms after is not", () => {
  const cutoff = "2026-11-23T00:00:00.000Z";
  assert.deepEqual(findEligible({ a: record("failed", cutoff) }, now, 30), ["a"]);
  assert.deepEqual(
    findEligible({ a: record("failed", "2026-11-23T00:00:00.001Z") }, now, 30),
    []
  );
});

test("archival prunes payloads, keeps receipt, and is idempotent", () => {
  const archived = archiveRecord(record("execution-complete", "2026-11-01T00:00:00Z"), "2026-12-23T00:00:00Z");
  assert.equal(archived.task.archivedAt, "2026-12-23T00:00:00Z");
  assert.equal(archived.task.executionTxHash, "abc");
  assert.equal(archived.events[0].data, undefined);
  assert.equal(archived.events[0].payloadPreview, undefined);
  assert.equal(archiveRecord(archived, "2027-01-01T00:00:00Z"), archived);
  assert.deepEqual(findEligible({ a: archived }, now, 30), []);
});
