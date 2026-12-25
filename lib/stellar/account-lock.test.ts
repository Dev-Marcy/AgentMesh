import assert from "node:assert/strict";
import test from "node:test";
import { Account, Keypair, Networks, type Transaction } from "@stellar/stellar-sdk";
import { StellarTestnetClient, type SettlementServer } from "./client";

const destination = Keypair.random().publicKey();
const request = (taskId: string) => ({
  taskId,
  destination,
  amountXlm: "1",
  participants: ["a", "b"],
  riskDecision: "approved" as const,
  outcome: "ok",
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

/** Keeps sequence numbers like Horizon does and records what was submitted. */
function fakeHorizon() {
  const sequences = new Map<string, bigint>();
  const submitted: { source: string; sequence: string }[] = [];
  const log: string[] = [];
  const server = {
    async loadAccount(id: string) {
      if (id !== destination) log.push(`load ${id.slice(0, 4)}`);
      await tick();
      return Object.assign(new Account(id, String(sequences.get(id) ?? BigInt(100))), {
        balances: [{ asset_type: "native", balance: "100", selling_liabilities: "0" }],
        subentry_count: 0, num_sponsored: 0, num_sponsoring: 0, data_attr: {},
      });
    },
    async root() { return { network_passphrase: Networks.TESTNET }; },
    ledgers() {
      return { order: () => ({ limit: () => ({
        call: async () => ({ records: [{ base_reserve_in_stroops: 5000000 }] }),
      }) }) };
    },
    async feeStats() { return { last_ledger_base_fee: "100" }; },
    async fetchBaseFee() {
      return 100;
    },
    async submitTransaction(transaction: Transaction) {
      await tick();
      const { source, sequence } = transaction;
      if (BigInt(sequence) !== (sequences.get(source) ?? BigInt(100)) + BigInt(1)) throw new Error("tx_bad_seq");
      sequences.set(source, BigInt(sequence));
      submitted.push({ source, sequence });
      return { successful: true, hash: Buffer.from(transaction.hash()).toString("hex"), ledger: 1 };
    },
  } as unknown as SettlementServer;
  return { server, submitted, log };
}

test("same-account tasks take distinct sequences and a failed build does not block the queue", async () => {
  const horizon = fakeHorizon();
  const secret = Keypair.random().secret();
  // Separate client instances, as each task creates its own.
  const client = () => new StellarTestnetClient(secret, undefined, { server: horizon.server });

  const results = await Promise.allSettled([
    client().settleAndRecordAudit(request("first")),
    client().settleAndRecordAudit({ ...request("broken"), amountXlm: "not-a-number" }),
    client().settleAndRecordAudit(request("second")),
  ]);

  assert.deepEqual(results.map((r) => r.status), ["fulfilled", "rejected", "fulfilled"]);
  assert.deepEqual(horizon.submitted.map((t) => t.sequence), ["101", "102"]);
});

test("another account does not wait in the queue", async () => {
  const horizon = fakeHorizon();
  const [a, b] = [Keypair.random(), Keypair.random()];
  await Promise.all(
    [a, b].map((key) =>
      new StellarTestnetClient(key.secret(), undefined, { server: horizon.server }).settleAndRecordAudit(request("t"))
    )
  );
  assert.equal(horizon.log.length, 2);
  assert.deepEqual(horizon.log, [`load ${a.publicKey().slice(0, 4)}`, `load ${b.publicKey().slice(0, 4)}`]);
  assert.deepEqual(horizon.submitted.map((t) => t.sequence), ["101", "101"]);
});

test("an unanswered submission is sent once, reported with its hash and releases the queue", async () => {
  const horizon = fakeHorizon();
  let calls = 0;
  const real = horizon.server.submitTransaction.bind(horizon.server);
  horizon.server.submitTransaction = ((transaction: Transaction) => {
    calls += 1;
    return calls === 1 ? new Promise(() => {}) : real(transaction);
  }) as SettlementServer["submitTransaction"];
  const client = new StellarTestnetClient(Keypair.random().secret(), undefined, { server: horizon.server, deadlineMs: 50 });

  const [lost, next] = await Promise.allSettled([
    client.settleAndRecordAudit(request("lost")),
    client.settleAndRecordAudit(request("next")),
  ]);

  assert.equal(lost.status, "rejected");
  assert.match(String((lost as PromiseRejectedResult).reason), /transaction [0-9a-f]{64}; check it before retrying/);
  assert.equal(next.status, "fulfilled");
  assert.equal(calls, 2);
});
