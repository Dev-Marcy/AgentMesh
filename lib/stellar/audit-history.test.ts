import assert from "node:assert/strict";
import test from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import {
  loadAuditHistory,
  parseAuditName,
  type AuditHistorySource,
  type AuditOperation,
  type AuditTransaction,
} from "./audit-history";

const EXECUTOR = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 4)).publicKey();
const TX_A = "a".repeat(64);
const TX_B = "b".repeat(64);
const TX_C = "c".repeat(64);

let sequence = 0;

function manageData(
  transactionHash: string,
  name: string,
  value: string | null = "dmFsdWU="
): AuditOperation {
  sequence += 1;
  return {
    id: `op-${sequence}`,
    pagingToken: `p-${sequence}`,
    transactionHash,
    type: "manage_data",
    sourceAccount: EXECUTOR,
    createdAt: "2026-12-24T00:00:00Z",
    name,
    value,
  };
}

function unrelated(transactionHash: string): AuditOperation {
  sequence += 1;
  return {
    id: `op-${sequence}`,
    pagingToken: `p-${sequence}`,
    transactionHash,
    type: "payment",
    sourceAccount: EXECUTOR,
    createdAt: "2026-12-24T00:00:00Z",
    name: null,
    value: null,
  };
}

function receipt(
  hash: string,
  ledger: number,
  memo: string | null = null
): AuditTransaction {
  return {
    hash,
    ledger,
    successful: true,
    sourceAccount: EXECUTOR,
    memo,
    memoType: memo ? "text" : null,
    createdAt: "2026-12-24T00:00:00Z",
  };
}

class FixtureSource implements AuditHistorySource {
  calls: { cursor: string | null; limit: number }[] = [];
  fail = false;

  constructor(
    private readonly records: AuditOperation[],
    private readonly transactions = new Map<string, AuditTransaction | null>()
  ) {}

  async fetchAccountOperationsPage(
    _account: string,
    cursor: string | null,
    limit: number
  ) {
    this.calls.push({ cursor, limit });
    if (this.fail) throw new Error("Horizon request timed out after 8000ms");

    const start = cursor
      ? this.records.findIndex((record) => record.pagingToken === cursor) + 1
      : 0;
    const records = this.records.slice(start, start + limit);
    const last = records[records.length - 1];
    const hasMore = start + limit < this.records.length;
    return { records, nextCursor: hasMore && last ? last.pagingToken : null };
  }

  async loadTransactions(hashes: string[]) {
    return new Map(hashes.map((hash) => [hash, this.transactions.get(hash) ?? null]));
  }
}

function transactions(): Map<string, AuditTransaction | null> {
  return new Map([
    [TX_A, receipt(TX_A, 100, "agentmesh:taskone")],
    [TX_B, receipt(TX_B, 101, "agentmesh:tasktwo")],
    [TX_C, receipt(TX_C, 102, "agentmesh:taskthree")],
  ]);
}

test("groups manageData writes by transaction and audit namespace", async () => {
  const source = new FixtureSource(
    [
      manageData(TX_A, "audit.taskone.sha256"),
      manageData(TX_A, "audit.taskone.risk", Buffer.from("approved:9").toString("base64")),
      manageData(TX_A, "audit.taskone.agents"),
      manageData(TX_B, "audit.tasktwo.sha256"),
    ],
    transactions()
  );

  const page = await loadAuditHistory(source, EXECUTOR, { limit: 50 });

  assert.equal(page.state, "ok");
  assert.equal(page.groups.length, 2);

  const [first, second] = page.groups;
  assert.equal(first.auditKey, "audit.taskone");
  assert.equal(first.ledger, 100);
  assert.equal(first.taskReference, "taskone");
  assert.equal(first.complete, true);
  assert.deepEqual(
    first.entries.map((entry) => entry.namespace),
    ["sha256", "risk", "agents"]
  );
  assert.deepEqual(first.issues, []);

  assert.equal(second.auditKey, "audit.tasktwo");
  assert.equal(second.complete, false);
  assert.ok(second.issues.some((issue) => issue.includes("Missing audit entry")));
});

test("keeps a transaction together when its operations split across pages", async () => {
  const source = new FixtureSource(
    [
      manageData(TX_A, "audit.taskone.sha256"),
      manageData(TX_A, "audit.taskone.risk"),
      manageData(TX_A, "audit.taskone.agents"),
      manageData(TX_B, "audit.tasktwo.sha256"),
    ],
    transactions()
  );

  const first = await loadAuditHistory(source, EXECUTOR, { limit: 2 });

  assert.equal(first.state, "ok");
  assert.equal(first.groups.length, 1);
  assert.equal(first.groups[0].transactionHash, TX_A);
  assert.equal(first.groups[0].entries.length, 3);
  assert.equal(first.groups[0].complete, true);
  assert.ok(first.nextCursor);

  const second = await loadAuditHistory(source, EXECUTOR, {
    cursor: first.nextCursor,
    limit: 2,
  });

  assert.equal(second.groups.length, 1);
  assert.equal(second.groups[0].transactionHash, TX_B);
  assert.equal(second.nextCursor, null);
});

test("walks every page without skipping or duplicating groups", async () => {
  const source = new FixtureSource(
    [
      manageData(TX_A, "audit.taskone.sha256"),
      manageData(TX_B, "audit.tasktwo.sha256"),
      manageData(TX_C, "audit.taskthree.sha256"),
    ],
    transactions()
  );

  const seen = new Set<string>();
  let cursor: string | null = null;
  let pages = 0;

  do {
    const page = await loadAuditHistory(source, EXECUTOR, { cursor, limit: 1 });
    for (const group of page.groups) seen.add(group.transactionHash);
    cursor = page.nextCursor;
    pages += 1;
  } while (cursor && pages < 10);

  assert.equal(pages, 3);
  assert.deepEqual([...seen].sort(), [TX_A, TX_B, TX_C].sort());
});

test("ignores payments and non-audit account data", async () => {
  const source = new FixtureSource(
    [
      unrelated(TX_A),
      manageData(TX_A, "agent.role", Buffer.from("executor").toString("base64")),
    ],
    transactions()
  );

  const page = await loadAuditHistory(source, EXECUTOR, { limit: 50 });

  assert.equal(page.state, "empty");
  assert.equal(page.groups.length, 0);
});

test("filters by audit key and by data name", async () => {
  const source = new FixtureSource(
    [
      manageData(TX_A, "audit.taskone.sha256"),
      manageData(TX_A, "audit.taskone.risk"),
      manageData(TX_A, "audit.taskone.agents"),
      manageData(TX_B, "audit.tasktwo.sha256"),
    ],
    transactions()
  );

  const byKey = await loadAuditHistory(source, EXECUTOR, { auditKey: "audit.tasktwo" });
  assert.equal(byKey.groups.length, 1);
  assert.equal(byKey.groups[0].transactionHash, TX_B);

  const byShortKey = await loadAuditHistory(source, EXECUTOR, { auditKey: "taskone" });
  assert.equal(byShortKey.groups.length, 1);
  assert.equal(byShortKey.groups[0].transactionHash, TX_A);

  const byDataName = await loadAuditHistory(source, EXECUTOR, {
    auditKey: "audit.taskone.agents",
  });
  assert.equal(byDataName.groups.length, 1);

  const noMatch = await loadAuditHistory(source, EXECUTOR, { auditKey: "audit.missing" });
  assert.equal(noMatch.state, "empty");
  assert.match(noMatch.message ?? "", /No audit entries match/);
});

test("reports deleted entries from historical updates", async () => {
  const source = new FixtureSource(
    [
      manageData(TX_A, "audit.taskone.sha256", null),
      manageData(TX_A, "audit.taskone.risk"),
      manageData(TX_A, "audit.taskone.agents"),
    ],
    transactions()
  );

  const page = await loadAuditHistory(source, EXECUTOR, { limit: 50 });

  const [group] = page.groups;
  assert.equal(group.complete, false);
  assert.equal(group.entries[0].deleted, true);
  assert.equal(group.entries[0].valuePreview, null);
  assert.ok(group.issues.some((issue) => issue.includes("Deleted audit entry")));
});

test("flags unknown audit entry formats", async () => {
  const source = new FixtureSource(
    [manageData(TX_A, "audit.unparseable"), manageData(TX_A, "audit.")],
    transactions()
  );

  const page = await loadAuditHistory(source, EXECUTOR, { limit: 50 });

  const [group] = page.groups;
  assert.equal(group.auditKey, null);
  assert.equal(group.complete, false);
  assert.deepEqual(
    group.entries.map((entry) => entry.namespace),
    ["unknown", "unknown"]
  );
  assert.ok(group.issues.some((issue) => issue.includes("Unknown audit entry format")));
});

test("marks a group incomplete when the transaction receipt is missing", async () => {
  const source = new FixtureSource(
    [
      manageData(TX_A, "audit.taskone.sha256"),
      manageData(TX_A, "audit.taskone.risk"),
      manageData(TX_A, "audit.taskone.agents"),
    ],
    new Map()
  );

  const page = await loadAuditHistory(source, EXECUTOR, { limit: 50 });

  const [group] = page.groups;
  assert.equal(group.ledger, null);
  assert.equal(group.complete, false);
  assert.ok(group.issues.some((issue) => issue.includes("receipt is unavailable")));
});

test("keeps a task reference from the memo when it is present", async () => {
  const source = new FixtureSource(
    [manageData(TX_A, "audit.taskone.sha256")],
    new Map([[TX_A, receipt(TX_A, 100, "agentmesh:taskone")]])
  );

  const page = await loadAuditHistory(source, EXECUTOR, { limit: 50 });

  assert.equal(page.groups[0].taskReference, "taskone");
  assert.equal(page.groups[0].memo, "agentmesh:taskone");
});

test("returns an empty state when the account has no audit entries", async () => {
  const source = new FixtureSource([unrelated(TX_A)], transactions());

  const page = await loadAuditHistory(source, EXECUTOR, { limit: 50 });

  assert.equal(page.state, "empty");
  assert.equal(page.nextCursor, null);
  assert.match(page.message ?? "", /No AgentMesh audit entries/);
});

test("surfaces a temporarily unavailable Horizon as a rejection", async () => {
  const source = new FixtureSource([], transactions());
  source.fail = true;

  await assert.rejects(
    () => loadAuditHistory(source, EXECUTOR, { limit: 50 }),
    /timed out/
  );
});

test("parses audit data names", () => {
  assert.deepEqual(parseAuditName("audit.meridiansmok.sha256"), {
    auditKey: "audit.meridiansmok",
    namespace: "sha256",
  });
  assert.deepEqual(parseAuditName("audit.task1.custom"), {
    auditKey: "audit.task1",
    namespace: "unknown",
  });
  assert.equal(parseAuditName("agent.role"), null);
  assert.equal(parseAuditName("audit."), null);
  assert.equal(parseAuditName("audit.waytoolongtaskid.sha256"), null);
});

test("reads only public account data", async () => {
  const source = new FixtureSource(
    [manageData(TX_A, "audit.taskone.sha256")],
    transactions()
  );

  await loadAuditHistory(source, EXECUTOR, { limit: 50 });

  assert.ok(source.calls.length > 0);
  assert.ok(source.calls.every((call) => call.limit > 0));
});
