import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import { StellarTestnetClient, type SettlementServer } from "./client";
import {
  admitSettlement,
  assertSettlementAllowed,
  pausedExecutionResult,
  readSettlementPause,
  requiresSettlement,
  SETTLEMENT_PAUSE_ENV,
  SETTLEMENT_PAUSE_FILE_ENV,
  SettlementPausedError,
  type SettlementPauseState,
} from "./settlement-pause";

const ALLOWED: SettlementPauseState = {
  paused: false,
  reason: "test allows settlement",
  source: "default",
  checkedAt: new Date().toISOString(),
};

const PAUSED: SettlementPauseState = {
  paused: true,
  reason: "maintenance window",
  source: "file",
  checkedAt: new Date().toISOString(),
};

function settlementRequest() {
  return {
    taskId: "pause-check-01",
    destination: Keypair.random().publicKey(),
    amountXlm: "0.0000001",
    participants: ["research-alpha", "risk-sentinel", "execution-node"],
    riskScore: 2,
    riskDecision: "approved" as const,
    outcome: "Test settlement",
  };
}

function withTempPauseFile(
  content: unknown,
  run: (file: string) => Promise<void> | void
): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agentmesh-pause-"));
  const file = path.join(dir, "settlement-pause.json");
  const previous = process.env[SETTLEMENT_PAUSE_FILE_ENV];
  process.env[SETTLEMENT_PAUSE_FILE_ENV] = file;
  fs.writeFileSync(
    file,
    typeof content === "string" ? content : JSON.stringify(content)
  );
  return Promise.resolve()
    .then(() => run(file))
    .finally(() => {
      if (previous === undefined) delete process.env[SETTLEMENT_PAUSE_FILE_ENV];
      else process.env[SETTLEMENT_PAUSE_FILE_ENV] = previous;
      fs.rmSync(dir, { recursive: true, force: true });
    });
}

test("pause before admission blocks new settlement tasks", async () => {
  await withTempPauseFile({ paused: true, reason: "maintenance window" }, () => {
    const state = readSettlementPause();
    assert.equal(state.paused, true);
    assert.equal(state.source, "file");
    assert.equal(state.reason, "Paused by operator");
    assert.throws(() => assertSettlementAllowed(state), SettlementPausedError);
  });
});

test("invalid pause configuration fails closed", async () => {
  const previous = process.env[SETTLEMENT_PAUSE_ENV];
  try {
    delete process.env[SETTLEMENT_PAUSE_FILE_ENV];
    process.env[SETTLEMENT_PAUSE_ENV] = "definitely-not-a-boolean";
    const fromEnv = readSettlementPause();
    assert.equal(fromEnv.paused, true);
    assert.match(fromEnv.reason, /Invalid AGENTMESH_SETTLEMENT_PAUSED/);
  } finally {
    if (previous === undefined) delete process.env[SETTLEMENT_PAUSE_ENV];
    else process.env[SETTLEMENT_PAUSE_ENV] = previous;
  }

  await withTempPauseFile("{not-json", () => {
    const state = readSettlementPause();
    assert.equal(state.paused, true);
    assert.match(state.reason, /not valid JSON/);
  });
});

test("a paused payment makes no Horizon calls", async () => {
  await withTempPauseFile({ paused: true }, async () => {
    let calls = 0;
    const server = new Proxy({} as SettlementServer, { get() {
      calls += 1;
      throw new Error("Unexpected Horizon access");
    } });
    const client = new StellarTestnetClient(Keypair.random().secret(), undefined, { server });
    await assert.rejects(client.settleAndRecordAudit(settlementRequest()), SettlementPausedError);
    assert.equal(calls, 0);
  });
});

test("read-only work remains available and lifting the pause allows new requests", async () => {
  await withTempPauseFile({ paused: true }, async (file) => {
    assert.equal(admitSettlement("execution-request").allowed, false);
    assert.deepEqual(admitSettlement("research"), { allowed: false, kind: "read-only" });
    fs.writeFileSync(file, JSON.stringify({ paused: false }));
    assert.deepEqual(admitSettlement("execution-request"), { allowed: true });
  });
  const blocked = pausedExecutionResult("read-only-01", PAUSED);
  assert.equal(blocked.status, "queued");
  assert.equal(blocked.txHash, undefined);
  assert.doesNotThrow(() => assertSettlementAllowed(ALLOWED));
});
