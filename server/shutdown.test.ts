import assert from "node:assert/strict";
import test from "node:test";
import { ShutdownCoordinator, waitForActiveWork } from "./shutdown";

test("shutdown is idempotent and closes streams and server once", async () => {
  let streamCloses = 0;
  let serverCloses = 0;
  const coordinator = new ShutdownCoordinator({
    graceMs: 20,
    closeStreams: () => {
      streamCloses++;
    },
    closeServer: (callback) => {
      serverCloses++;
      callback();
    },
    activeWork: () => [],
  });

  const first = coordinator.shutdown();
  const second = coordinator.shutdown();
  assert.equal(first, second);
  assert.equal(await first, true);
  assert.equal(streamCloses, 1);
  assert.equal(serverCloses, 1);
});

test("shutdown waits for active work that completes within the grace period", async () => {
  let resolveWork!: () => void;
  const work = new Promise<void>((resolve) => {
    resolveWork = resolve;
  });
  const completing = waitForActiveWork([work], 50);
  setTimeout(resolveWork, 10);
  assert.equal(await completing, true);
});

test("shutdown reports hanging active work after the grace period", async () => {
  const hanging = new Promise<void>(() => {});
  assert.equal(await waitForActiveWork([hanging], 10), false);
});
