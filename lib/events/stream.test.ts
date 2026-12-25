import assert from "node:assert/strict";
import test from "node:test";
import type { CoordinationEvent } from "@/lib/types";
import {
  TaskStreamHub,
  eventsToReplay,
  formatSseEvent,
  mergeEvents,
} from "./stream";

function event(id: string): CoordinationEvent {
  return {
    id,
    taskId: "task-1",
    type: "skill.responded",
    timestamp: "2026-12-23T00:00:00.000Z",
    layer: "gensyn",
  };
}

const stored = ["e1", "e2", "e3", "e4", "e5"].map(event);
const ids = (events: CoordinationEvent[]) => events.map((e) => e.id);

test("frames carry the stable event id for Last-Event-ID resume", () => {
  const frame = formatSseEvent(event("e3"));
  assert.ok(frame.startsWith("id: e3\ndata: "));
  assert.ok(frame.endsWith("\n\n"));
  assert.equal(JSON.parse(frame.split("\ndata: ")[1]).id, "e3");
});

test("initial load replays the full stored history", () => {
  const { events, mode } = eventsToReplay(stored, undefined);
  assert.equal(mode, "initial");
  assert.deepEqual(ids(events), ["e1", "e2", "e3", "e4", "e5"]);
});

test("reconnect resumes strictly after the known id", () => {
  const { events, mode } = eventsToReplay(stored, "e3");
  assert.equal(mode, "resumed");
  assert.deepEqual(ids(events), ["e4", "e5"]);
  assert.deepEqual(ids(eventsToReplay(stored, "e5").events), []);
});

test("unknown id safely recovers with a full replay", () => {
  const { events, mode } = eventsToReplay(stored, "from-another-task");
  assert.equal(mode, "unknown-id-full-replay");
  assert.deepEqual(ids(events), ["e1", "e2", "e3", "e4", "e5"]);
});

test("disconnect during a burst, reconnect, and a second subscriber stay ordered and unique", () => {
  const hub = new TaskStreamHub();
  const burst = stored.slice(2); // e3..e5 arrive live

  // Subscriber A: initial snapshot e1..e2, then live burst, drops after e3.
  const aFrames: string[] = [];
  const unsubscribeA = hub.subscribe("task-1", (frame) => aFrames.push(frame));
  let aTimeline = mergeEvents(stored.slice(0, 2), []);
  hub.publish(burst[0]);
  unsubscribeA(); // disconnect mid-burst
  hub.publish(burst[1]);
  hub.publish(burst[2]);
  assert.equal(aFrames.length, 1, "no delivery after disconnect");
  assert.equal(hub.subscriberCount("task-1"), 0, "listener state released");

  const aSeen = [...aTimeline, event("e3")];
  // Reconnect with Last-Event-ID=e3: only e4..e5 replay.
  const replay = eventsToReplay(stored, "e3").events;
  aTimeline = mergeEvents(aSeen, replay);
  assert.deepEqual(ids(aTimeline), ["e1", "e2", "e3", "e4", "e5"]);

  // Unknown-id full replay reconciles against the snapshot with no dupes.
  const fullReplay = eventsToReplay(stored, "stale-id").events;
  assert.deepEqual(ids(mergeEvents(aTimeline, fullReplay)), ids(aTimeline));

  // Second subscriber gets live events independently; cleanup is per-client.
  const bFrames: string[] = [];
  const cFrames: string[] = [];
  const unsubscribeB = hub.subscribe("task-1", (frame) => bFrames.push(frame));
  const unsubscribeC = hub.subscribe("task-1", (frame) => cFrames.push(frame));
  hub.publish(event("e6"));
  assert.equal(bFrames.length, 1);
  assert.equal(cFrames.length, 1);
  assert.ok(bFrames[0].startsWith("id: e6\n"));
  unsubscribeB();
  hub.publish(event("e7"));
  assert.equal(bFrames.length, 1);
  assert.equal(cFrames.length, 2);
  unsubscribeC();
  unsubscribeC(); // idempotent
  assert.equal(hub.subscriberCount("task-1"), 0);
});

test("mergeEvents preserves snapshot order and drops duplicates", () => {
  const merged = mergeEvents(
    [event("e1"), event("e2"), event("e3")],
    [event("e2"), event("e3"), event("e4")]
  );
  assert.deepEqual(ids(merged), ["e1", "e2", "e3", "e4"]);
});
