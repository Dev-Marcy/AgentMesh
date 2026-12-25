import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";
import express from "express";
import type { AxlMode, ReadinessReport } from "@/lib/readiness";
import { createReadinessHandler } from "./readiness-route";

async function serve(t: TestContext, ready: boolean) {
  const calls: AxlMode[] = [];
  const clock = { now: 0 };
  const app = express();
  app.get(
    "/ready",
    createReadinessHandler(
      async (axl): Promise<ReadinessReport> => {
        calls.push(axl);
        return { ready, network: "stellar-testnet", checkedAt: "", checks: [] };
      },
      () => clock.now
    )
  );
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const { port } = server.address() as AddressInfo;
  return { calls, clock, get: (query = "") => fetch(`http://127.0.0.1:${port}/ready${query}`) };
}

test("/ready maps readiness to 200 or 503", async (t) => {
  assert.equal((await (await serve(t, true)).get()).status, 200);
  const response = await (await serve(t, false)).get();
  assert.equal(response.status, 503);
  assert.equal(((await response.json()) as ReadinessReport).ready, false);
});

test("/ready forwards the AXL mode and rejects unknown values", async (t) => {
  const { calls, get } = await serve(t, true);
  await get();
  await get("?axl=optional");
  await get("?axl=required");
  assert.equal((await get("?axl=yes")).status, 400);
  assert.equal((await get("?axl=optional&axl=required")).status, 400);
  assert.deepEqual(calls, ["off", "optional", "required"]);
});

test("/ready shares one run between callers until the result expires", async (t) => {
  const { calls, clock, get } = await serve(t, true);
  await Promise.all([get(), get(), get()]);
  clock.now = 14_999;
  await get();
  assert.equal(calls.length, 1);
  clock.now = 15_000;
  await get();
  assert.equal(calls.length, 2);
});
