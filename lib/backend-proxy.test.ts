import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { once } from "node:events";
import { afterEach, test } from "node:test";
import { proxyEventStream, proxyJson } from "./backend-proxy";

const servers: Server[] = [];

async function fixture(handler: (request: IncomingMessage, response: ServerResponse) => void) {
  const server = createServer(handler);
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return { baseUrl: `http://127.0.0.1:${address.port}`, server };
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  })));
});

test("JSON proxy preserves upstream 404 and 429 statuses and Retry-After", async () => {
  const { baseUrl } = await fixture((request, response) => {
    if (request.url === "/no-server") {
      response.writeHead(404, { "x-render-routing": "no-server" });
      response.end("not routed");
      return;
    }
    if (request.url === "/missing") {
      response.writeHead(404, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ error: "not_found" }));
      return;
    }
    response.writeHead(429, { "Content-Type": "application/json", "Retry-After": "3" });
    response.end(JSON.stringify({ error: "rate_limited" }));
  });

  const notFound = await proxyJson(baseUrl, "/missing", new Request("http://app.test/api/tasks/x"));
  assert.equal(notFound.status, 404);
  assert.deepEqual(await notFound.json(), { error: "not_found" });

  const noServer = await proxyJson(baseUrl, "/no-server", new Request("http://app.test"));
  assert.equal(noServer.status, 502);
  assert.match((await noServer.json()).error, /No AgentMesh backend/);

  const limited = await proxyJson(baseUrl, "/limited", new Request("http://app.test/api/tasks"));
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "3");
  assert.deepEqual(await limited.json(), { error: "rate_limited" });
});

test("JSON proxy normalizes suspended service and malformed upstream payloads", async () => {
  const { baseUrl } = await fixture((request, response) => {
    if (request.url === "/suspended") {
      response.writeHead(503, { "x-render-routing": "suspend" });
      response.end("warming");
      return;
    }
    if (request.url === "/malformed-error") {
      response.writeHead(429, { "Content-Type": "application/json" });
      response.end("not-json");
      return;
    }
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end("not-json");
  });

  const suspended = await proxyJson(baseUrl, "/suspended", new Request("http://app.test"));
  assert.equal(suspended.status, 503);
  assert.equal(suspended.headers.get("retry-after"), "5");
  assert.match((await suspended.json()).error, /waking up/);

  const malformed = await proxyJson(baseUrl, "/malformed", new Request("http://app.test"));
  assert.equal(malformed.status, 502);
  assert.match((await malformed.json()).error, /invalid response/);

  const malformedError = await proxyJson(baseUrl, "/malformed-error", new Request("http://app.test"));
  assert.equal(malformedError.status, 429);
});

test("JSON proxy maps missing backends and request deadlines", async () => {
  const unavailable = await proxyJson("http://127.0.0.1:1", "/tasks", new Request("http://app.test"), {}, 100);
  assert.equal(unavailable.status, 503);

  const { baseUrl } = await fixture((_request, response) => {
    setTimeout(() => {
      if (!response.destroyed) response.end(JSON.stringify({ tasks: [] }));
    }, 100);
  });
  const timedOut = await proxyJson(baseUrl, "/tasks", new Request("http://app.test"), {}, 10);
  assert.equal(timedOut.status, 504);
  assert.match((await timedOut.json()).error, /timed out/);
});

test("event stream reports upstream HTTP errors as JSON with their status", async () => {
  const { baseUrl } = await fixture((_request, response) => {
    response.writeHead(429, { "Content-Type": "application/json", "Retry-After": "4" });
    response.end(JSON.stringify({ error: "rate_limited" }));
  });
  const response = await proxyEventStream(baseUrl, "/events", new Request("http://app.test"));
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("retry-after"), "4");
  assert.deepEqual(await response.json(), { error: "rate_limited" });
});

test("healthy event streams outlive the connection deadline", async () => {
  const { baseUrl } = await fixture((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.flushHeaders();
    response.write("data: first\n\n");
    setTimeout(() => response.write("data: still-open\n\n"), 60);
  });
  const response = await proxyEventStream(baseUrl, "/events", new Request("http://app.test"), 10);
  assert.equal(response.status, 200);
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let received = "";
  while (!received.includes("still-open")) {
    const chunk = await reader.read();
    assert.equal(chunk.done, false);
    received += decoder.decode(chunk.value);
  }
  assert.match(received, /data: still-open/);
  await reader.cancel();
});

test("event stream propagates client disconnect to the upstream", async () => {
  let disconnected!: () => void;
  const upstreamClosed = new Promise<void>((resolve) => { disconnected = resolve; });
  const { baseUrl } = await fixture((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.flushHeaders();
    response.write("data: ready\n\n");
    const timer = setInterval(() => response.write("data: ping\n\n"), 20);
    response.on("close", () => {
      clearInterval(timer);
      disconnected();
    });
  });
  const controller = new AbortController();
  const response = await proxyEventStream(baseUrl, "/events", new Request("http://app.test", { signal: controller.signal }));
  const reader = response.body!.getReader();
  await reader.read();
  controller.abort();
  await assert.rejects(reader.read());
  await Promise.race([
    upstreamClosed,
    new Promise((_, reject) => setTimeout(() => reject(new Error("upstream was not cancelled")), 500)),
  ]);
});
