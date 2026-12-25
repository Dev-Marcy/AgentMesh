import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import { Keypair, Networks, TransactionBuilder } from "@stellar/stellar-sdk";
import { taskAuditNamespace, StellarTestnetClient } from "./client";
import {
  createHorizonServer,
  formatXlm,
  parseStroops,
  PreflightError,
  preflightSettlement,
} from "./preflight";

// Throwaway keys and a loopback Horizon fixture: no test touches a real network.
const executor = Keypair.random();
const recipient = Keypair.random();
const prefix = taskAuditNamespace("task-1");
const SOURCE = executor.publicKey();
const DESTINATION = recipient.publicKey();

type Fixture = ReturnType<typeof defaultFixture>;
let fixture: Fixture;
let submitted: string[];
let requests: string[];
let url: string;

function account(id: string, balance: string) {
  return {
    id,
    account_id: id,
    sequence: "1",
    subentry_count: 0,
    num_sponsoring: 0,
    num_sponsored: 0,
    balances: [
      {
        asset_type: "native",
        balance,
        buying_liabilities: "0.0000000",
        selling_liabilities: "0.0000000",
      },
    ],
    data: {} as Record<string, string>,
    _links: { data: { href: "/accounts/{id}/data/{key}", templated: true } },
  };
}

function defaultFixture() {
  return {
    status: 200,
    hang: false,
    passphrase: Networks.TESTNET as string,
    baseFee: "100",
    baseReserve: 5_000_000 as number | undefined,
    accounts: {
      [SOURCE]: account(SOURCE, "100.0000000"),
      [DESTINATION]: account(DESTINATION, "1.0000000"),
    } as Record<string, ReturnType<typeof account>>,
  };
}

const server = http.createServer(async (req, res) => {
  const path = new URL(req.url ?? "/", "http://fixture").pathname;
  requests.push(path);
  if (fixture.hang) return;
  const reply = (status: number, body: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  };
  if (fixture.status !== 200) return reply(fixture.status, {});
  if (req.method === "POST" && path === "/transactions") {
    let body = "";
    for await (const chunk of req) body += chunk;
    submitted.push(new URLSearchParams(body).get("tx") ?? "");
    return reply(200, { successful: true, hash: "abc", ledger: 7 });
  }
  if (path === "/") return reply(200, { network_passphrase: fixture.passphrase });
  if (path === "/fee_stats") {
    return reply(200, { last_ledger_base_fee: fixture.baseFee });
  }
  if (path === "/ledgers") {
    return reply(200, {
      _links: {},
      _embedded: { records: [{ base_reserve_in_stroops: fixture.baseReserve }] },
    });
  }
  const found = fixture.accounts[path.replace("/accounts/", "")];
  return found ? reply(200, found) : reply(404, { status: 404 });
});

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
});
beforeEach(() => {
  fixture = defaultFixture();
  submitted = [];
  requests = [];
});

const horizon = (timeoutMs?: number) =>
  createHorizonServer(url, { allowHttp: true, timeoutMs });

async function preflight(
  overrides: Partial<Parameters<typeof preflightSettlement>[1]> = {},
  timeoutMs?: number
) {
  const { report } = await preflightSettlement(horizon(timeoutMs), {
    source: SOURCE,
    destination: DESTINATION,
    amountXlm: "1",
    ...overrides,
  });
  return report;
}

const codes = (report: { failures: { code: string }[] }) =>
  report.failures.map((failure) => failure.code);

function settle(amountXlm = "1", taskId = "task-1") {
  return new StellarTestnetClient(executor.secret(), horizon()).settleAndRecordAudit({
    taskId,
    destination: DESTINATION,
    amountXlm,
    participants: ["a", "b"],
    riskScore: 2,
    riskDecision: "approved",
    outcome: "ok",
  });
}

test("parseStroops keeps seven fractional digits exact", () => {
  assert.equal(parseStroops("0.0000001"), BigInt(1));
  assert.equal(parseStroops("12345678901.1234567"), BigInt("123456789011234567"));
  assert.equal(parseStroops("1.5"), BigInt(15_000_000));
  assert.equal(parseStroops("922337203685.4775807"), BigInt("9223372036854775807"));
  assert.equal(parseStroops("922337203685.4775808"), null);
  assert.equal(formatXlm(BigInt(-1)), "-0.0000001");
  assert.equal(formatXlm(BigInt("123456789011234567")), "12345678901.1234567");
});

test("reserve boundary: the exact balance passes and one stroop less fails", async () => {
  // 1 XLM base reserve + 1.5 XLM for three entries + 0.00004 XLM fee + payment.
  fixture.accounts[SOURCE] = account(SOURCE, "2.5000401");
  const exact = await preflight({ amountXlm: "0.0000001" });
  assert.equal(exact.ok, true);
  assert.equal(exact.estimate?.remaining, BigInt(0));

  fixture.accounts[SOURCE] = account(SOURCE, "2.5000400");
  const short = await preflight({ amountXlm: "0.0000001" });
  assert.deepEqual(codes(short), ["insufficient_funds"]);
  assert.equal(short.estimate?.remaining, BigInt(-1));
  assert.match(short.failures[0].message, /short by 0\.0000001 XLM/);
});

test("liabilities, subentries and sponsorships adjust the available balance", async () => {
  const source = fixture.accounts[SOURCE];
  source.balances[0].selling_liabilities = "10.0000001";
  source.subentry_count = 5;
  source.num_sponsoring = 3;
  source.num_sponsored = 4;
  const { estimate } = await preflight();
  assert.equal(estimate?.currentReserve, BigInt(6 * 5_000_000));
  assert.equal(formatXlm(estimate!.available), "86.9999999");
});

test("an account below its reserve reports a negative available balance", async () => {
  fixture.accounts[SOURCE] = account(SOURCE, "0.5000000");
  const report = await preflight();
  assert.deepEqual(codes(report), ["insufficient_funds"]);
  assert.equal(formatXlm(report.estimate!.available), "-0.5000000");
});

test("existing audit entries need no new reserve", async () => {
  const source = fixture.accounts[SOURCE];
  source.data = { [`${prefix}.sha256`]: "AA==", [`${prefix}.risk`]: "AA==" };
  assert.equal((await preflight({ taskId: "task-1" })).estimate?.newDataEntries, 1);
  source.data[`${prefix}.agents`] = "AA==";
  const existing = await preflight({ taskId: "task-1" });
  assert.equal(existing.estimate?.newDataEntries, 0);
  assert.equal(existing.estimate?.newEntryReserve, BigInt(0));
  assert.equal((await preflight({ taskId: "task-2" })).estimate?.newDataEntries, 3);
  assert.equal((await preflight()).estimate?.newDataEntries, 3);
});

test("fee and base reserve changes move the requirement", async () => {
  fixture.accounts[SOURCE] = account(SOURCE, "3.5000400");
  assert.equal((await preflight()).ok, true);

  fixture.baseFee = "101";
  const report = await preflight();
  assert.deepEqual(codes(report), ["insufficient_funds"]);
  assert.equal(report.estimate?.fee, BigInt(404));
  assert.equal(report.estimate?.remaining, BigInt(-4));

  fixture.baseFee = "100";
  fixture.baseReserve = 5_000_001;
  assert.equal((await preflight()).estimate?.remaining, BigInt(-5));
});

test("a self-payment only needs the fee and reserve", async () => {
  fixture.accounts[SOURCE] = account(SOURCE, "2.5000400");
  const report = await preflight({ destination: SOURCE, amountXlm: "50" });
  assert.equal(report.ok, true);
  assert.equal(report.estimate?.payment, BigInt(0));
});

test("the 1,000 subentry limit is checked at its boundary", async () => {
  fixture.accounts[SOURCE] = account(SOURCE, "10000.0000000");
  fixture.accounts[SOURCE].subentry_count = 997;
  assert.equal((await preflight()).ok, true);
  fixture.accounts[SOURCE].subentry_count = 998;
  assert.deepEqual(codes(await preflight()), ["subentry_limit"]);
});

test("malformed inputs fail without contacting Horizon", async () => {
  const malformed = [
    "", " 1", "-1", "+1", "0", "0.0000000", "1e-7", ".5", "1.", "1,5",
    "0.00000001", "NaN", "922337203685.4775808", "1\n",
  ];
  for (const amountXlm of malformed) {
    assert.deepEqual(codes(await preflight({ amountXlm })), ["invalid_amount"], amountXlm);
  }
  assert.deepEqual(codes(await preflight({ source: "", destination: "GBAD" })), [
    "invalid_source",
    "invalid_destination",
  ]);
  assert.deepEqual(requests, []);
});

test("missing accounts are reported individually and together", async () => {
  delete fixture.accounts[DESTINATION];
  const destinationOnly = await preflight();
  assert.deepEqual(codes(destinationOnly), ["destination_not_found"]);
  assert.ok(destinationOnly.estimate);

  delete fixture.accounts[SOURCE];
  assert.deepEqual(codes(await preflight()), [
    "destination_not_found",
    "source_not_found",
  ]);
});

test("a Horizon server on another network is rejected", async () => {
  fixture.passphrase = Networks.PUBLIC;
  assert.deepEqual(codes(await preflight()), ["wrong_network"]);
});

test("Horizon errors, timeouts and unexpected data never produce an estimate", async () => {
  const assertUnavailable = async (timeoutMs?: number) => {
    const report = await preflight({}, timeoutMs);
    assert.deepEqual(codes(report), ["horizon_unavailable"]);
    assert.equal(report.estimate, null);
  };
  fixture.status = 503;
  await assertUnavailable();

  fixture = { ...defaultFixture(), hang: true };
  await assertUnavailable(100);

  fixture = { ...defaultFixture(), baseFee: "" };
  await assertUnavailable();

  fixture = { ...defaultFixture(), baseReserve: undefined };
  await assertUnavailable();
});

test("an unreachable Horizon server is reported as unavailable", async () => {
  const closed = http.createServer();
  await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
  const { port } = closed.address() as AddressInfo;
  await new Promise((resolve) => closed.close(resolve));
  const { report } = await preflightSettlement(
    createHorizonServer(`http://127.0.0.1:${port}`, { allowHttp: true }),
    { source: SOURCE, destination: DESTINATION, amountXlm: "1" }
  );
  assert.deepEqual(codes(report), ["horizon_unavailable"]);
});

test("settlement stops before signing when the preflight fails", async (t) => {
  const sign = t.mock.method(Keypair.prototype, "signDecorated");
  const rejects = (code: string, amount?: string) =>
    assert.rejects(settle(amount), (error) => {
      assert.ok(error instanceof PreflightError);
      assert.deepEqual(codes(error.report), [code]);
      return true;
    });

  await rejects("invalid_amount", "1e-7");
  fixture.accounts[SOURCE] = account(SOURCE, "2.0000000");
  await rejects("insufficient_funds");
  fixture = defaultFixture();
  delete fixture.accounts[DESTINATION];
  await rejects("destination_not_found");
  fixture.status = 503;
  await rejects("horizon_unavailable");

  assert.equal(sign.mock.callCount(), 0);
  assert.deepEqual(submitted, []);

  // Proves that the spy observes the real signing path.
  fixture = defaultFixture();
  await settle();
  assert.equal(sign.mock.callCount(), 1);
});

test("a passing settlement signs exactly what the preflight estimated", async () => {
  fixture.baseFee = "250";
  const { estimate } = await preflight({ amountXlm: "0.0000001", taskId: "task-1" });
  const result = await settle("0.0000001");
  assert.equal(result.txHash, "abc");
  assert.equal(submitted.length, 1);

  const transaction = TransactionBuilder.fromXDR(submitted[0], Networks.TESTNET);
  assert.equal(transaction.fee, String(estimate?.fee));
  assert.deepEqual(
    transaction.operations.map((operation) =>
      operation.type === "manageData" ? operation.name : operation.type
    ),
    ["payment", `${prefix}.sha256`, `${prefix}.risk`, `${prefix}.agents`]
  );
  const [payment] = transaction.operations;
  assert.ok(payment.type === "payment" && payment.amount === "0.0000001");
});

test("settlement refuses to replace an existing audit entry", async () => {
  fixture.accounts[SOURCE].data[`${prefix}.risk`] = "AA==";
  await assert.rejects(settle(), /Audit entries already exist/);
  assert.equal(submitted.length, 0);
});
