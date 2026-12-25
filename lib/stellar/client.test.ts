import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { Keypair } from "@stellar/stellar-sdk";
import test from "node:test";
import { sanitizeTaskId, StellarTestnetClient, taskAuditNamespace } from "./client";

// ---------------------------------------------------------------------------
// taskAuditNamespace — collision resistance and format
// ---------------------------------------------------------------------------

test("taskAuditNamespace: distinct ids that share a sanitized prefix map to different namespaces", () => {
  // "TASK-001" and "task--001" both sanitize to "task001" with the old scheme.
  const a = taskAuditNamespace("TASK-001");
  const b = taskAuditNamespace("task--001");
  assert.notEqual(a, b, "collision: two distinct task IDs share the same namespace");
});

test("taskAuditNamespace: same id always returns the same namespace (deterministic)", () => {
  assert.equal(taskAuditNamespace("TASK-001"), taskAuditNamespace("TASK-001"));
});

test("taskAuditNamespace: format is audit.v1.<32 lowercase hex chars>", () => {
  const ns = taskAuditNamespace("hello");
  assert.match(ns, /^audit\.v1\.[0-9a-f]{32}$/);
});

test("taskAuditNamespace: hex segment matches first 32 chars of sha256(taskId)", () => {
  const taskId = "hello";
  const expected = createHash("sha256").update(taskId).digest("hex").slice(0, 32);
  assert.equal(taskAuditNamespace(taskId), `audit.v1.${expected}`);
});

test("taskAuditNamespace: case variants map to different namespaces", () => {
  assert.notEqual(taskAuditNamespace("Task"), taskAuditNamespace("task"));
  assert.notEqual(taskAuditNamespace("TASK-002"), taskAuditNamespace("task-002"));
});

test("taskAuditNamespace: punctuation-only id produces a valid namespace", () => {
  const ns = taskAuditNamespace("---___!!!");
  assert.match(ns, /^audit\.v1\.[0-9a-f]{32}$/);
});

test("taskAuditNamespace: non-ASCII id produces a valid namespace", () => {
  const ns = taskAuditNamespace("tâche-évaluation-01");
  assert.match(ns, /^audit\.v1\.[0-9a-f]{32}$/);
  // Must differ from a sanitized ASCII variant.
  assert.notEqual(ns, taskAuditNamespace("tacheevaluation01"));
});

test("taskAuditNamespace: long shared-prefix ids are distinguishable", () => {
  const prefix = "a".repeat(100);
  const a = taskAuditNamespace(`${prefix}1`);
  const b = taskAuditNamespace(`${prefix}2`);
  assert.notEqual(a, b);
});

test("taskAuditNamespace: resulting key with longest suffix fits in 64 bytes", () => {
  // longest suffix = ".sha256" (7 bytes)
  const ns = taskAuditNamespace("any-task");
  const fullKey = `${ns}.sha256`;
  assert.ok(
    Buffer.byteLength(fullKey, "utf8") <= 64,
    `key "${fullKey}" exceeds 64 bytes: ${Buffer.byteLength(fullKey, "utf8")}`,
  );
});

test("taskAuditNamespace: memo text fits in 28 bytes", () => {
  // Keep the short memo compatible with earlier receipts.
  const memo = `agentmesh:${sanitizeTaskId("an-example-task-1234567890")}`;
  assert.ok(
    Buffer.byteLength(memo, "utf8") <= 28,
    `memo "${memo}" exceeds 28 bytes: ${Buffer.byteLength(memo, "utf8")}`,
  );
});

// ---------------------------------------------------------------------------
// sanitizeTaskId — legacy behaviour preserved
// ---------------------------------------------------------------------------

test("sanitizeTaskId: legacy behaviour — normalizes task identifiers for Stellar data keys", () => {
  assert.equal(sanitizeTaskId("Meridian-Smoke_01"), "meridiansmok");
});

test("sanitizeTaskId: legacy behaviour — enforces the twelve-character audit-key budget", () => {
  assert.equal(sanitizeTaskId("abcdefghijklmnop"), "abcdefghijkl");
});

test("sanitizeTaskId: legacy behaviour — falls back when no safe characters remain", () => {
  assert.equal(sanitizeTaskId("---___!!!"), "task");
});

// ---------------------------------------------------------------------------
// StellarTestnetClient.lookupAuditReceipt — fake-server driven tests
// ---------------------------------------------------------------------------

/**
 * Build a minimal fake Stellar account that the client can call `.loadAccount`
 * on.  `data_attr` values must be base64-encoded strings, mirroring the real
 * Horizon response format.
 */
function fakeAccount(entries: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(entries).map(([k, v]) => [k, Buffer.from(v).toString("base64")]),
  );
}

/**
 * Returns a StellarTestnetClient whose internal `server` is replaced with a
 * fake that returns the supplied account data for `loadAccount`, without ever
 * touching Stellar Testnet.
 */
function clientWithFakeServer(accountData: Record<string, string>): StellarTestnetClient {
  // Construct with a structurally valid but unfunded Testnet secret so the
  // constructor's StrKey check passes, then replace the server.
  const TEST_SECRET = Keypair.random().secret();
  const client = new StellarTestnetClient(TEST_SECRET, "https://horizon-testnet.stellar.org");

  // Patch the private `server` field with a duck-typed fake.
  const fakeServer = new EventEmitter() as EventEmitter & {
    loadAccount: () => Promise<{ data_attr: Record<string, string> }>;
  };
  fakeServer.loadAccount = async () => ({ data_attr: accountData });

  // Access the private field via the index signature – acceptable in tests.
  (client as unknown as Record<string, unknown>)["server"] = fakeServer;
  return client;
}

test("lookupAuditReceipt: returns v1 namespace when present", async () => {
  const taskId = "TASK-001";
  const ns = taskAuditNamespace(taskId);
  const data = fakeAccount({
    [`${ns}.sha256`]: "deadbeef",
    [`${ns}.risk`]: "approved:9",
    [`${ns}.agents`]: "cafebabe",
  });
  const client = clientWithFakeServer(data);
  const result = await client.lookupAuditReceipt("GANY", taskId);
  assert.ok(result !== null);
  assert.equal(result.namespace, ns);
  assert.equal(result.legacy, false);
  assert.equal(result.data[`${ns}.risk`], "approved:9");
});

test("lookupAuditReceipt: falls back to legacy key when v1 is absent", async () => {
  const taskId = "Meridian-Smoke_01";
  const legacyPrefix = `audit.${sanitizeTaskId(taskId)}`; // audit.meridiansmok
  const data = fakeAccount({
    [`${legacyPrefix}.sha256`]: "aabbccdd",
    [`${legacyPrefix}.risk`]: "approved:10",
  });
  const client = clientWithFakeServer(data);
  const result = await client.lookupAuditReceipt("GANY", taskId);
  assert.ok(result !== null);
  assert.equal(result.namespace, legacyPrefix);
  assert.equal(result.legacy, true);
  assert.equal(result.data[`${legacyPrefix}.risk`], "approved:10");
});

test("lookupAuditReceipt: returns null when neither v1 nor legacy key is found", async () => {
  const data = fakeAccount({ "agent.name": "some-unrelated-agent" });
  const client = clientWithFakeServer(data);
  const result = await client.lookupAuditReceipt("GANY", "TASK-999");
  assert.equal(result, null);
});

test("lookupAuditReceipt: unrelated account data entries are not included in result", async () => {
  const taskId = "TASK-001";
  const ns = taskAuditNamespace(taskId);
  const data = fakeAccount({
    "agent.name": "executor",
    "agent.role": "executor",
    [`${ns}.sha256`]: "deadbeef",
    [`${ns}.risk`]: "approved:8",
  });
  const client = clientWithFakeServer(data);
  const result = await client.lookupAuditReceipt("GANY", taskId);
  assert.ok(result !== null);
  assert.ok(!("agent.name" in result.data), "unrelated key leaked into result");
  assert.ok(!("agent.role" in result.data), "unrelated key leaked into result");
});

test("lookupAuditReceipt: v1 wins over legacy when both are present (no cross-task overwrite)", async () => {
  // If somehow both v1 and legacy keys exist, v1 must be returned.
  const taskId = "Meridian-Smoke_01";
  const v1Ns = taskAuditNamespace(taskId);
  const legacyNs = `audit.${sanitizeTaskId(taskId)}`;
  const data = fakeAccount({
    [`${v1Ns}.sha256`]: "v1digest",
    [`${v1Ns}.risk`]: "approved:7",
    [`${legacyNs}.sha256`]: "olddigest",
    [`${legacyNs}.risk`]: "approved:10",
  });
  const client = clientWithFakeServer(data);
  const result = await client.lookupAuditReceipt("GANY", taskId);
  assert.ok(result !== null);
  assert.equal(result.legacy, false);
  assert.equal(result.data[`${v1Ns}.risk`], "approved:7");
});

test("lookupAuditReceipt: two distinct ids that share a legacy prefix resolve independently", async () => {
  const idA = "TASK-001";
  const idB = "task--001";
  // Both sanitize to "task001", but their v1 namespaces are different.
  assert.equal(sanitizeTaskId(idA), sanitizeTaskId(idB)); // confirm the collision
  assert.notEqual(taskAuditNamespace(idA), taskAuditNamespace(idB)); // confirm the fix

  const nsA = taskAuditNamespace(idA);
  const nsB = taskAuditNamespace(idB);

  const dataA = fakeAccount({ [`${nsA}.risk`]: "approved:9" });
  const dataB = fakeAccount({ [`${nsB}.risk`]: "rejected:3" });

  const clientA = clientWithFakeServer(dataA);
  const resultA = await clientA.lookupAuditReceipt("GANY", idA);
  assert.ok(resultA !== null);
  assert.equal(resultA.data[`${nsA}.risk`], "approved:9");

  const clientB = clientWithFakeServer(dataB);
  const resultB = await clientB.lookupAuditReceipt("GANY", idB);
  assert.ok(resultB !== null);
  assert.equal(resultB.data[`${nsB}.risk`], "rejected:3");
});
