import test from "node:test";
import assert from "node:assert/strict";
import { SchedulerFullError, TaskScheduler } from "./scheduler";
import { decodeRequestEnvelope } from "../lib/axl/envelope";

test("a full scheduler rejects new requests and releases slots after failure", async () => {
  const queue = new TaskScheduler({ maxActive: 1, maxWaiting: 1 });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const first = queue.schedule("one", async () => { await gate; throw new Error("failed"); });
  const second = queue.schedule("two", async () => "done");
  assert.equal(queue.getState("two"), "queued");
  assert.equal(queue.canAccept(), false);
  await assert.rejects(queue.schedule("three", async () => undefined), SchedulerFullError);
  release();
  await assert.rejects(first, /failed/);
  assert.equal(await second, "done");
  assert.equal(queue.size, 0);
});

test("the runner rejects inconsistent services and returns the outer id", () => {
  const request = (service: string) => ({
    id: "outer", method: "SendMessage", params: { message: { parts: [{
      text: JSON.stringify({ service, request: { id: "inner", method: "score_risk", params: {} } }),
    }] } },
  });
  assert.equal(decodeRequestEnvelope(request("execute_intent")).ok, false);
  const valid = decodeRequestEnvelope(request("score_risk"));
  assert.ok(valid.ok);
  assert.equal(valid.value.requestId, "outer");
});
