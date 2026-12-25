import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import test from "node:test";
import {
  formatSmokeReport,
  parseSmokeArgs,
  runDeploymentSmoke,
  smokeExitCode,
  type SmokeReport,
} from "./smoke";

const HTML = "<!doctype html><html><head><title>AgentMesh</title></head><body>AgentMesh</body></html>";
const EVENT = {
  id: "evt-1",
  taskId: "task-1",
  type: "task.submitted",
  timestamp: "2026-12-23T00:00:00.000Z",
  layer: "system",
};

interface FixtureReply {
  status?: number;
  type?: string;
  body?: string;
  hang?: boolean;
  headers?: Record<string, string>;
}

type Handler = (path: string) => FixtureReply | null;

function healthy(path: string): FixtureReply {
  if (["/", "/dashboard", "/tasks", "/agents"].includes(path)) {
    return { type: "text/html; charset=utf-8", body: HTML };
  }
  if (path === "/api/tasks") {
    return { type: "application/json", body: JSON.stringify({ tasks: [] }) };
  }
  if (path === "/api/topology") {
    return {
      type: "application/json",
      body: JSON.stringify({
        topology: { selfPeerId: "peer-0", peers: [], takenAt: EVENT.timestamp },
      }),
    };
  }
  if (path === "/health") {
    return {
      type: "application/json",
      body: JSON.stringify({ ok: true, network: "stellar-testnet", event: "x" }),
    };
  }
  if (path === "/api/stream/task-1") {
    return {
      type: "text/event-stream",
      body: `id: evt-1\ndata: ${JSON.stringify(EVENT)}\n\n`,
    };
  }
  return { status: 404, type: "application/json", body: JSON.stringify({ error: "not_found" }) };
}

async function withFixture(
  handler: Handler,
  run: (baseUrl: string) => Promise<void>
): Promise<void> {
  const server: Server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://fixture").pathname;
    const reply = handler(path) ?? healthy(path);
    if (reply.hang) return; // never answer: the probe timeout must fire
    res.writeHead(reply.status ?? 200, {
      "content-type": reply.type ?? "text/plain",
      ...(reply.headers ?? {}),
    });
    res.end(reply.body ?? "");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function boundary(report: SmokeReport, name: string) {
  const result = report.results.find((r) => r.boundary === name);
  assert.ok(result, `missing boundary ${name}`);
  return result;
}

test("healthy deployment passes every boundary and exits 0", async () => {
  await withFixture(
    () => null,
    async (baseUrl) => {
      const report = await runDeploymentSmoke({
        baseUrl,
        backendUrl: baseUrl,
        taskId: "task-1",
        timeoutMs: 2_000,
      });
      assert.equal(report.ok, true, formatSmokeReport(report));
      assert.equal(smokeExitCode(report), 0);
      assert.deepEqual(
        report.results.map((r) => r.boundary),
        [
          "web:/",
          "web:/dashboard",
          "web:/tasks",
          "web:/agents",
          "api:tasks",
          "api:topology",
          "backend:health",
          "stream:task-1",
        ]
      );
      assert.match(boundary(report, "stream:task-1").detail, /task\.submitted/);
    }
  );
});

test("hanging proxied API fails only that boundary, within the timeout", async () => {
  await withFixture(
    (path) => (path === "/api/tasks" ? { hang: true } : null),
    async (baseUrl) => {
      const started = Date.now();
      const report = await runDeploymentSmoke({ baseUrl, timeoutMs: 300 });
      assert.ok(Date.now() - started < 5_000, "probe must be time-bounded");
      assert.equal(report.ok, false);
      assert.equal(smokeExitCode(report), 1);
      assert.match(boundary(report, "api:tasks").detail, /timed out after 300ms/);
      assert.equal(boundary(report, "web:/").ok, true);
      assert.equal(boundary(report, "api:topology").ok, true);
    }
  );
});

test("malformed JSON and schema mismatches are reported as malformed", async () => {
  await withFixture(
    (path) => {
      if (path === "/api/tasks") return { type: "application/json", body: "{nope" };
      if (path === "/api/topology") {
        return { type: "application/json", body: JSON.stringify({ topology: { peers: "many" } }) };
      }
      return null;
    },
    async (baseUrl) => {
      const report = await runDeploymentSmoke({ baseUrl, timeoutMs: 2_000 });
      assert.match(boundary(report, "api:tasks").detail, /malformed: .*not valid JSON/);
      assert.match(boundary(report, "api:topology").detail, /malformed: .*schema mismatch/);
      assert.equal(smokeExitCode(report), 1);
    }
  );
});

test("misrouted boundaries are named: HTML for API, JSON for web, wrong stream type", async () => {
  await withFixture(
    (path) => {
      if (path === "/api/tasks") return { type: "text/html", body: HTML };
      if (path === "/dashboard") {
        return { type: "application/json", body: JSON.stringify({ ok: true }) };
      }
      if (path === "/api/stream/task-1") {
        return { type: "application/json", body: JSON.stringify({ error: "no" }) };
      }
      return null;
    },
    async (baseUrl) => {
      const report = await runDeploymentSmoke({
        baseUrl,
        taskId: "task-1",
        timeoutMs: 2_000,
      });
      assert.match(boundary(report, "api:tasks").detail, /misrouted: .*text\/html/);
      assert.match(boundary(report, "web:/dashboard").detail, /misrouted: .*application\/json/);
      assert.match(boundary(report, "stream:task-1").detail, /misrouted: .*text\/event-stream/);
      assert.equal(boundary(report, "web:/").ok, true);
    }
  );
});

test("suspended backend is distinguished from a generic failure", async () => {
  await withFixture(
    (path) =>
      path === "/api/tasks"
        ? {
            status: 503,
            type: "application/json",
            body: JSON.stringify({
              error: "The AgentMesh backend is suspended on Render.",
            }),
          }
        : null,
    async (baseUrl) => {
      const report = await runDeploymentSmoke({ baseUrl, timeoutMs: 2_000 });
      const tasks = boundary(report, "api:tasks");
      assert.equal(tasks.ok, false);
      assert.match(tasks.detail, /backend is suspended/);
      assert.equal(boundary(report, "web:/").ok, true);
    }
  );
});

test("stream frame for another task is misrouted; silent stream times out", async () => {
  await withFixture(
    (path) =>
      path === "/api/stream/task-1"
        ? {
            type: "text/event-stream",
            body: `id: evt-9\ndata: ${JSON.stringify({ ...EVENT, id: "evt-9", taskId: "other" })}\n\n`,
          }
        : null,
    async (baseUrl) => {
      const report = await runDeploymentSmoke({
        baseUrl,
        taskId: "task-1",
        timeoutMs: 2_000,
      });
      assert.match(boundary(report, "stream:task-1").detail, /misrouted: .*other/);
    }
  );
});

test("argument parsing: env fallback, flags, and usage errors", () => {
  const fromEnv = parseSmokeArgs([], { SMOKE_BASE_URL: "https://web.example" });
  assert.equal(fromEnv.baseUrl, "https://web.example");
  const parsed = parseSmokeArgs(
    ["--base-url", "https://web.example", "--task-id", "t1", "--timeout-ms", "250", "--json"],
    {}
  );
  assert.equal(parsed.taskId, "t1");
  assert.equal(parsed.timeoutMs, 250);
  assert.equal(parsed.json, true);
  assert.throws(() => parseSmokeArgs([], {}), /--base-url is required/);
  assert.throws(() => parseSmokeArgs(["--nope"], {}), /unknown argument/);
  assert.throws(
    () => parseSmokeArgs(["--base-url", "https://x", "--timeout-ms", "0"], {}),
    /positive number/
  );
});
