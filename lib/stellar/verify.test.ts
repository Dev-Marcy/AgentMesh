import assert from "node:assert/strict";
import test from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import {
  normalizeXlmAmount,
  verifySettlement,
  type ReceiptOperation,
  type ReceiptSource,
  type ReceiptTransaction,
  type RecordedSettlement,
} from "./verify";

const EXECUTOR = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 1)).publicKey();
const RECIPIENT = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 2)).publicKey();
const OTHER = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 3)).publicKey();
const TX_HASH = "a".repeat(64);
const AUDIT_KEY = "audit.task1";

function transaction(overrides: Partial<ReceiptTransaction> = {}): ReceiptTransaction {
  return {
    hash: TX_HASH,
    successful: true,
    ledger: 1234,
    sourceAccount: EXECUTOR,
    memo: "agentmesh:task1",
    memoType: "text",
    createdAt: "2026-12-24T00:00:00Z",
    ...overrides,
  };
}

function operation(overrides: Partial<ReceiptOperation> = {}): ReceiptOperation {
  return {
    id: "op-payment",
    pagingToken: "1",
    transactionHash: TX_HASH,
    type: "payment",
    sourceAccount: EXECUTOR,
    assetType: "native",
    from: EXECUTOR,
    to: RECIPIENT,
    amount: "0.0000001",
    name: null,
    value: null,
    ...overrides,
  };
}

function auditOperation(namespace: string, value: string | null = "dmFsdWU="): ReceiptOperation {
  return operation({
    id: `op-${namespace}`,
    pagingToken: `p-${namespace}`,
    type: "manage_data",
    assetType: null,
    from: null,
    to: null,
    amount: null,
    name: `${AUDIT_KEY}.${namespace}`,
    value,
  });
}

function completePages(): ReceiptOperation[][] {
  return [
    [
      operation(),
      auditOperation("sha256"),
      auditOperation("risk", Buffer.from("approved:7").toString("base64")),
      auditOperation("agents"),
    ],
  ];
}

function settlement(overrides: Partial<RecordedSettlement> = {}): RecordedSettlement {
  return {
    taskId: "task1",
    txHash: TX_HASH,
    ledger: 1234,
    auditKey: AUDIT_KEY,
    sourceAccount: EXECUTOR,
    destinationAccount: RECIPIENT,
    amountXlm: "0.0000001",
    riskDecision: "approved",
    ...overrides,
  };
}

type FixtureSource = ReceiptSource & { calls: string[] };

function fixtureSource(options: {
  transaction?: ReceiptTransaction | null;
  pages?: ReceiptOperation[][];
  transactionError?: Error;
  operationsError?: Error;
}): FixtureSource {
  const calls: string[] = [];
  return {
    calls,
    async loadTransaction(hash) {
      calls.push(`tx:${hash}`);
      if (options.transactionError) throw options.transactionError;
      return options.transaction === undefined ? transaction() : options.transaction;
    },
    async fetchOperationsPage(_hash, cursor) {
      calls.push(`ops:${cursor ?? "start"}`);
      if (options.operationsError) throw options.operationsError;
      const index = cursor ? Number(cursor) : 0;
      const records = options.pages?.[index] ?? [];
      const next = options.pages && index + 1 < options.pages.length ? String(index + 1) : null;
      return { records, nextCursor: next };
    },
  };
}

test("verifies a settlement when every check matches", async () => {
  const source = fixtureSource({ pages: completePages() });

  const result = await verifySettlement(settlement(), source);

  assert.equal(result.status, "verified");
  assert.equal(result.ledger, 1234);
  assert.equal(result.checks.length, 10);
  assert.deepEqual(
    result.checks.filter((check) => check.state !== "pass"),
    []
  );
});

test("verifies operations split across Horizon pages", async () => {
  const source = fixtureSource({
    pages: [
      [operation()],
      [auditOperation("sha256")],
      [auditOperation("risk", Buffer.from("approved:7").toString("base64"))],
      [auditOperation("agents")],
    ],
  });

  const result = await verifySettlement(settlement(), source);

  assert.equal(result.status, "verified");
  assert.deepEqual(source.calls, [
    `tx:${TX_HASH}`,
    "ops:start",
    "ops:1",
    "ops:2",
    "ops:3",
  ]);
});

test("reports a mismatch for the wrong amount", async () => {
  const pages = completePages();
  pages[0][0] = operation({ amount: "0.0000002" });

  const result = await verifySettlement(settlement(), fixtureSource({ pages }));

  assert.equal(result.status, "mismatched");
  assert.equal(check(result, "amount").state, "fail");
  assert.equal(check(result, "destination").state, "pass");
});

test("reports a mismatch for the wrong recipient", async () => {
  const pages = completePages();
  pages[0][0] = operation({ to: OTHER });

  const result = await verifySettlement(settlement(), fixtureSource({ pages }));

  assert.equal(result.status, "mismatched");
  assert.equal(check(result, "destination").state, "fail");
  assert.equal(check(result, "amount").state, "fail");
});

test("reports a mismatch when an audit entry is missing", async () => {
  const pages = completePages();
  pages[0] = pages[0].filter((entry) => entry.name !== `${AUDIT_KEY}.agents`);

  const result = await verifySettlement(settlement(), fixtureSource({ pages }));

  assert.equal(result.status, "mismatched");
  assert.equal(check(result, "audit.agents").state, "fail");
  assert.match(check(result, "audit.agents").detail ?? "", /missing/);
});

test("reports a mismatch for a deleted audit entry", async () => {
  const pages = completePages();
  pages[0][3] = auditOperation("agents", null);

  const result = await verifySettlement(settlement(), fixtureSource({ pages }));

  assert.equal(result.status, "mismatched");
  assert.equal(check(result, "audit.agents").state, "fail");
  assert.equal(check(result, "audit.agents").actual, "deleted");
});

test("reports a mismatch for a failed transaction", async () => {
  const result = await verifySettlement(
    settlement(),
    fixtureSource({ transaction: transaction({ successful: false }), pages: completePages() })
  );

  assert.equal(result.status, "mismatched");
  assert.equal(check(result, "success").state, "fail");
});

test("reports a mismatch for the wrong ledger", async () => {
  const result = await verifySettlement(
    settlement({ ledger: 9999 }),
    fixtureSource({ pages: completePages() })
  );

  assert.equal(result.status, "mismatched");
  assert.equal(check(result, "ledger").state, "fail");
});

test("reports a mismatch for the wrong risk decision", async () => {
  const result = await verifySettlement(
    settlement({ riskDecision: "rejected" }),
    fixtureSource({ pages: completePages() })
  );

  assert.equal(result.status, "mismatched");
  assert.equal(check(result, "audit.risk").state, "fail");
});

test("reports a mismatch when the task memo does not match", async () => {
  const result = await verifySettlement(
    settlement(),
    fixtureSource({
      transaction: transaction({ memo: "agentmesh:other" }),
      pages: completePages(),
    })
  );

  assert.equal(result.status, "mismatched");
  assert.equal(check(result, "memo").state, "fail");
});

test("returns pending when Horizon has not returned the transaction yet", async () => {
  const result = await verifySettlement(
    settlement(),
    fixtureSource({ transaction: null })
  );

  assert.equal(result.status, "pending");
  assert.equal(result.checks.length, 0);
});

test("returns pending when no transaction hash is recorded", async () => {
  const result = await verifySettlement(
    settlement({ txHash: "" }),
    fixtureSource({ pages: completePages() })
  );

  assert.equal(result.status, "pending");
  assert.equal(result.txHash, "");
  assert.equal(result.explorerUrl, null);
});

test("returns pending when the recorded settlement is incomplete", async () => {
  const result = await verifySettlement(
    settlement({ destinationAccount: null, amountXlm: null }),
    fixtureSource({ pages: completePages() })
  );

  assert.equal(result.status, "pending");
  assert.equal(check(result, "destination").state, "unknown");
  assert.equal(check(result, "amount").state, "unknown");
});

test("returns unavailable when the transaction lookup times out", async () => {
  const result = await verifySettlement(
    settlement(),
    fixtureSource({ transactionError: new Error("Horizon request timed out after 8000ms") })
  );

  assert.equal(result.status, "unavailable");
  assert.equal(result.checks.length, 0);
  assert.match(result.message, /submitted nothing/);
});

test("returns unavailable when operation pages time out", async () => {
  const result = await verifySettlement(
    settlement(),
    fixtureSource({ operationsError: new Error("Horizon request timed out after 8000ms") })
  );

  assert.equal(result.status, "unavailable");
  assert.equal(result.ledger, 1234);
});

test("the verifier only reads Horizon", async () => {
  const source = fixtureSource({ pages: completePages() });
  await verifySettlement(settlement(), source);

  assert.deepEqual(source.calls, [`tx:${TX_HASH}`, "ops:start"]);
  assert.equal(
    Object.keys(source).filter((key) => /submit|sign|send/i.test(key)).length,
    0
  );
});

test("normalizeXlmAmount compares exact stroop values", () => {
  assert.equal(normalizeXlmAmount("0.0000001"), "0.0000001");
  assert.equal(normalizeXlmAmount("1"), "1.0000000");
  assert.equal(normalizeXlmAmount("1.5000000"), "1.5000000");
  assert.equal(normalizeXlmAmount("01.10"), "1.1000000");
  assert.equal(normalizeXlmAmount("0.00000001"), null);
  assert.equal(normalizeXlmAmount("1e-7"), null);
  assert.equal(normalizeXlmAmount(""), null);
  assert.notEqual(normalizeXlmAmount("0.0000001"), normalizeXlmAmount("0.0000002"));
});

function check(
  result: Awaited<ReturnType<typeof verifySettlement>>,
  id: string
) {
  const found = result.checks.find((entry) => entry.id === id);
  assert.ok(found, `expected a ${id} check`);
  return found;
}

test("another operation source cannot satisfy an executor receipt", async () => {
  const pages = completePages();
  pages[0][0] = operation({ from: OTHER, sourceAccount: OTHER });
  const result = await verifySettlement(settlement(), fixtureSource({ pages }));
  assert.equal(result.status, "mismatched");
});
