import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createServer, get } from "node:http";
import test from "node:test";
import { SseHub } from "./sse-hub";

/** A writable whose backpressure the test controls. */
class FakeSink extends EventEmitter {
  frames: string[] = [];
  blocked = false;
  destroyed = false;

  write(frame: string): boolean {
    this.frames.push(frame);
    return !this.blocked;
  }

  destroy(): void {
    this.destroyed = true;
    this.emit("close");
  }

  resume(): void {
    this.blocked = false;
    this.emit("drain");
  }
}

function blockedSink(): FakeSink {
  const sink = new FakeSink();
  sink.blocked = true;
  return sink;
}

test("a blocked client queues frames without delaying a healthy one, then resumes in order", () => {
  const hub = new SseHub({ queueLimit: 10 });
  const slow = blockedSink();
  const healthy = new FakeSink();
  hub.subscribe("t", slow);
  hub.subscribe("t", healthy);

  for (const frame of ["a", "b", "c", "d"]) hub.publish("t", frame);

  assert.deepEqual(healthy.frames, ["a", "b", "c", "d"]);
  assert.deepEqual(slow.frames, ["a"], "nothing more is written while blocked");
  assert.equal(hub.stats().queuedFrames, 3);

  slow.resume();
  assert.deepEqual(slow.frames, ["a", "b", "c", "d"]);
  assert.equal(hub.stats().queuedFrames, 0);
  assert.equal(hub.stats().droppedFrames, 0);
});

test("history replay honors backpressure, precedes live frames and is not capped", () => {
  const hub = new SseHub({ queueLimit: 2 });
  const sink = blockedSink();
  hub.subscribe("t", sink, ["h1", "h2", "h3", "h4", "h5"]);
  hub.publish("t", "live");

  assert.deepEqual(sink.frames, ["h1"]);
  assert.equal(sink.destroyed, false);

  sink.resume();
  assert.deepEqual(sink.frames, ["h1", "h2", "h3", "h4", "h5", "live"]);
});

test("exceeding the cap disconnects only the lagging client and counts the drops", () => {
  const hub = new SseHub({ queueLimit: 2 });
  const slow = blockedSink();
  const healthy = new FakeSink();
  hub.subscribe("t", slow);
  hub.subscribe("t", healthy);

  for (const frame of ["a", "b", "c", "d", "e"]) hub.publish("t", frame);

  assert.equal(slow.destroyed, true);
  assert.equal(slow.listenerCount("drain"), 0);
  assert.equal(slow.listenerCount("close"), 0);
  assert.deepEqual(healthy.frames, ["a", "b", "c", "d", "e"]);
  assert.deepEqual(hub.stats(), {
    activeClients: 1,
    activeTasks: 1,
    queuedFrames: 0,
    droppedFrames: 3,
    overflowDisconnects: 1,
    errorDisconnects: 0,
  });

  const reconnected = new FakeSink();
  hub.subscribe("t", reconnected, ["a", "b", "c", "d", "e"]);
  assert.deepEqual(reconnected.frames, ["a", "b", "c", "d", "e"]);
});

test("write errors and throwing writes release the client", () => {
  const hub = new SseHub();
  const errored = new FakeSink();
  hub.subscribe("t", errored);
  errored.emit("error", new Error("EPIPE"));

  const throwing = new FakeSink();
  throwing.write = () => {
    throw new Error("write after end");
  };
  hub.subscribe("t", throwing);
  hub.publish("t", "a");

  assert.equal(errored.destroyed, true);
  assert.equal(throwing.destroyed, true);
  assert.equal(hub.stats().errorDisconnects, 2);
  assert.equal(hub.stats().activeTasks, 0);
  assert.doesNotThrow(() => errored.emit("error", new Error("late")));
});

test("many connect, block, overflow and disconnect cycles leak nothing", (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const hub = new SseHub({ queueLimit: 3, pingIntervalMs: 10 });
  const sinks: FakeSink[] = [];

  for (let cycle = 0; cycle < 500; cycle += 1) {
    const sink = blockedSink();
    sinks.push(sink);
    const unsubscribe = hub.subscribe(`task-${cycle % 5}`, sink);
    if (cycle % 2 === 0) {
      for (let i = 0; i < 6; i += 1) hub.publish(`task-${cycle % 5}`, `${i}`);
    } else {
      unsubscribe();
      unsubscribe();
    }
  }

  const written = sinks.map((sink) => sink.frames.length);
  t.mock.timers.tick(1_000);

  assert.deepEqual(sinks.map((sink) => sink.frames.length), written, "no ping timer survives");
  assert.ok(sinks.every((sink) => sink.listenerCount("drain") === 0));
  assert.ok(sinks.every((sink) => sink.listenerCount("close") === 0));
  assert.equal(hub.stats().activeClients, 0);
  assert.equal(hub.stats().activeTasks, 0);
  assert.equal(hub.stats().overflowDisconnects, 250);
});

test("pings keep an idle healthy client alive and skip a blocked one", (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const hub = new SseHub({ pingIntervalMs: 10 });
  const healthy = new FakeSink();
  const slow = blockedSink();
  const stop = [hub.subscribe("t", healthy), hub.subscribe("t", slow, ["h"])];

  t.mock.timers.tick(20);

  assert.deepEqual(healthy.frames, [": ping\n\n", ": ping\n\n"]);
  assert.deepEqual(slow.frames, ["h"]);
  stop.forEach((unsubscribe) => unsubscribe());
});

test("serves the existing stream format over a real HTTP response", async () => {
  const hub = new SseHub();
  let responseClosed: Promise<unknown> | undefined;
  const server = createServer((_req, res) => {
    responseClosed = new Promise((resolve) => res.once("close", resolve));
    res.setHeader("Content-Type", "text/event-stream");
    hub.subscribe("t", res, ['data: {"id":"1"}\n\n']);
    hub.publish("t", 'data: {"id":"2"}\n\n');
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };

  const expected = 'data: {"id":"1"}\n\ndata: {"id":"2"}\n\n';
  let body = "";
  await new Promise<void>((resolve, reject) => {
    const request = get({ host: "127.0.0.1", port }, (res) => {
      res.on("data", (chunk) => {
        body += chunk;
        if (body.length >= expected.length) {
          request.destroy();
          resolve();
        }
      });
    });
    request.on("error", reject);
  });
  assert.equal(body, expected);
  await responseClosed;

  await new Promise<void>((resolve) => server.close(() => resolve()));
  assert.equal(hub.stats().activeClients, 0);
});
