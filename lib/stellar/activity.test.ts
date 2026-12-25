import assert from "node:assert/strict";
import test from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import {
  ActivityError,
  fetchAccountActivity,
  normalizeEffectRecord,
  normalizePaymentRecord,
  type FetchLike,
} from "./activity";
import { isValidStellarPublicKey } from "./validation";

const ACCOUNT_A = "GA6WQQU5X7CXVDEJCY5QCOAFOQ64ECJ5BWA2T4KR7OY3576VMZISO2NP";
const ACCOUNT_B = "GBKMQ46KSCLDVI64CXUS3XRNNQILLSAUQG2NVSSD23B56FOPQV6XCAWA";
const ISSUER = "GDNB7V22JXMZZ7VSPTBX4KS2OY3HINZVHUELVSVJZDFTG42DPRNJDTMI";
const TX_HASH = "3892b4b5cc4f08d7c093a61ee5411e0712a3ea3a8725ba40ad85d78c7e2eb063";

type FakeResponse = {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
};

function fixtureFetch(handler: (url: URL, call: number) => FakeResponse) {
  const calls: string[] = [];
  const fetchImpl: FetchLike = async (input) => {
    const url = new URL(input);
    calls.push(input);
    const spec = handler(url, calls.length);
    const status = spec.status ?? 200;
    const headers = spec.headers ?? {};
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
      json: async () => spec.body,
    };
  };
  return { fetchImpl, calls };
}

function horizonPage(records: unknown[]) {
  return { _embedded: { records } };
}

function paymentRecord(overrides: Record<string, unknown>) {
  return {
    id: "pay-1",
    paging_token: "101",
    created_at: "2026-12-23T10:00:00Z",
    transaction_hash: TX_HASH,
    transaction_successful: true,
    type: "payment",
    type_i: 1,
    asset_type: "native",
    from: ACCOUNT_B,
    to: ACCOUNT_A,
    amount: "12.5000000",
    ...overrides,
  };
}

test("public key validation matches Stellar StrKey", () => {
  for (let i = 0; i < 5; i += 1) {
    assert.equal(isValidStellarPublicKey(Keypair.random().publicKey()), true);
  }
  assert.equal(isValidStellarPublicKey(ACCOUNT_A), true);
  assert.equal(isValidStellarPublicKey(ACCOUNT_B), true);
  assert.equal(isValidStellarPublicKey(""), false);
  assert.equal(isValidStellarPublicKey("not-an-account"), false);
  assert.equal(isValidStellarPublicKey(ACCOUNT_A.toLowerCase()), false);
  assert.equal(isValidStellarPublicKey(`${ACCOUNT_A.slice(0, -1)}A`), false);
});

test("normalizes received XLM payment with direction, counterparty and exact amount", () => {
  const item = normalizePaymentRecord(
    ACCOUNT_A,
    paymentRecord({ type: "payment", from: ACCOUNT_B, to: ACCOUNT_A, amount: "12.5000000" })
  );
  assert.equal(item.known, true);
  assert.equal(item.kind, "payment");
  assert.equal(item.direction, "in");
  assert.equal(item.counterparty, ACCOUNT_B);
  assert.equal(item.amount, "12.5000000");
  assert.deepEqual(item.asset, { type: "native", code: "XLM", issuer: null });
  assert.equal(item.transactionHash, TX_HASH);
  assert.equal(item.successful, true);
});

test("normalizes sent XLM payment", () => {
  const item = normalizePaymentRecord(
    ACCOUNT_A,
    paymentRecord({ from: ACCOUNT_A, to: ACCOUNT_B, amount: "3.0000000" })
  );
  assert.equal(item.direction, "out");
  assert.equal(item.counterparty, ACCOUNT_B);
  assert.equal(item.amount, "3.0000000");
  assert.deepEqual(item.asset, { type: "native", code: "XLM", issuer: null });
});

test("normalizes path payments as payments with their delivered asset", () => {
  const item = normalizePaymentRecord(
    ACCOUNT_A,
    paymentRecord({
      type: "path_payment_strict_receive",
      from: ACCOUNT_B,
      to: ACCOUNT_A,
      amount: "5.25",
      asset_type: "credit_alphanum4",
      asset_code: "USDC",
      asset_issuer: ISSUER,
      source_amount: "1.0",
      source_asset_type: "native",
    })
  );
  assert.equal(item.kind, "payment");
  assert.equal(item.direction, "in");
  assert.equal(item.amount, "5.25");
  assert.deepEqual(item.asset, {
    type: "credit_alphanum4",
    code: "USDC",
    issuer: ISSUER,
  });
});

test("normalizes issued assets with code, issuer and exact amount", () => {
  const item = normalizePaymentRecord(
    ACCOUNT_A,
    paymentRecord({
      id: "pay-issued",
      from: ACCOUNT_A,
      to: ACCOUNT_B,
      amount: "0.5000000",
      asset_type: "credit_alphanum4",
      asset_code: "USDC",
      asset_issuer: ISSUER,
    })
  );
  assert.equal(item.direction, "out");
  assert.equal(item.counterparty, ACCOUNT_B);
  assert.equal(item.amount, "0.5000000");
  assert.deepEqual(item.asset, {
    type: "credit_alphanum4",
    code: "USDC",
    issuer: ISSUER,
  });
});

test("normalizes create_account and account_merge payments", () => {
  const funded = normalizePaymentRecord(
    ACCOUNT_A,
    {
      id: "create-1",
      paging_token: "102",
      created_at: "2026-12-23T10:01:00Z",
      transaction_hash: TX_HASH,
      transaction_successful: true,
      type: "create_account",
      funder: ACCOUNT_B,
      account: ACCOUNT_A,
      starting_balance: "10000000.0000000",
    }
  );
  assert.equal(funded.kind, "create_account");
  assert.equal(funded.direction, "in");
  assert.equal(funded.counterparty, ACCOUNT_B);
  assert.equal(funded.amount, "10000000.0000000");

  const merged = normalizePaymentRecord(
    ACCOUNT_A,
    {
      id: "merge-1",
      paging_token: "103",
      created_at: "2026-12-23T10:02:00Z",
      transaction_hash: TX_HASH,
      type: "account_merge",
      account: ACCOUNT_A,
      into: ACCOUNT_B,
    }
  );
  assert.equal(merged.kind, "account_merge");
  assert.equal(merged.direction, "out");
  assert.equal(merged.counterparty, ACCOUNT_B);
});

test("preserves unknown payment records with raw fields intact", () => {
  const raw = {
    id: "unknown-1",
    paging_token: "104",
    created_at: "2026-12-23T10:03:00Z",
    type: "future_payment_kind",
    custom_field: "keep-me",
  };
  const item = normalizePaymentRecord(ACCOUNT_A, raw);
  assert.equal(item.known, false);
  assert.equal(item.kind, "future_payment_kind");
  assert.equal(item.direction, "unknown");
  assert.equal(item.amount, null);
  assert.equal(item.asset, null);
  assert.equal(item.raw.custom_field, "keep-me");
});

test("normalizes effect credits and debits from transaction links", () => {
  const credited = normalizeEffectRecord(ACCOUNT_A, {
    id: "effect-1",
    paging_token: "201",
    account: ACCOUNT_A,
    created_at: "2026-12-23T10:04:00Z",
    type: "account_credited",
    amount: "7.0000000",
    asset_type: "credit_alphanum12",
    asset_code: "TESTASSET",
    asset_issuer: ISSUER,
    _links: { transaction: { href: `https://horizon-testnet.stellar.org/transactions/${TX_HASH}` } },
  });
  assert.equal(credited.source, "effects");
  assert.equal(credited.kind, "credit");
  assert.equal(credited.known, true);
  assert.equal(credited.direction, "in");
  assert.equal(credited.amount, "7.0000000");
  assert.deepEqual(credited.asset, {
    type: "credit_alphanum12",
    code: "TESTASSET",
    issuer: ISSUER,
  });
  assert.equal(credited.transactionHash, TX_HASH);

  const debited = normalizeEffectRecord(ACCOUNT_A, {
    id: "effect-2",
    paging_token: "202",
    account: ACCOUNT_A,
    created_at: "2026-12-23T10:05:00Z",
    type: "account_debited",
    amount: "2.0000000",
    asset_type: "native",
  });
  assert.equal(debited.kind, "debit");
  assert.equal(debited.direction, "out");
  assert.equal(debited.amount, "2.0000000");
});

test("preserves unknown effect records", () => {
  const item = normalizeEffectRecord(ACCOUNT_A, {
    id: "effect-unknown",
    paging_token: "203",
    account: ACCOUNT_A,
    created_at: "2026-12-23T10:06:00Z",
    type: "contract_credited",
    extra: 42,
  });
  assert.equal(item.known, false);
  assert.equal(item.kind, "contract_credited");
  assert.equal(item.direction, "unknown");
  assert.equal(item.raw.extra, 42);
});

test("fetches payments and effects, deduplicates nothing across distinct tokens", async () => {
  const { fetchImpl } = fixtureFetch((url) => {
    if (url.pathname.endsWith("/payments")) {
      return {
        body: horizonPage([
          paymentRecord({ id: "pay-1", paging_token: "101", from: ACCOUNT_B, to: ACCOUNT_A }),
        ]),
      };
    }
    return {
      body: horizonPage([
        {
          id: "effect-1",
          paging_token: "201",
          account: ACCOUNT_A,
          created_at: "2026-12-23T10:04:00Z",
          type: "account_debited",
          amount: "1.0000000",
          asset_type: "native",
          _links: { transaction: { href: `/transactions/${TX_HASH}` } },
        },
      ]),
    };
  });

  const result = await fetchAccountActivity({ account: ACCOUNT_A, fetchImpl });
  assert.equal(result.account, ACCOUNT_A);
  assert.equal(result.items.length, 2);
  assert.equal(result.items[0].source, "effects"); // newer timestamp first
  assert.equal(result.items[1].source, "payments");
  assert.deepEqual(result.nextCursors, {});
});

test("paginates with cursors and reports truncation at maxPages", async () => {
  const pageOne = [
    paymentRecord({ id: "pay-4", paging_token: "104", created_at: "2026-12-23T10:04:00Z" }),
    paymentRecord({ id: "pay-3", paging_token: "103", created_at: "2026-12-23T10:03:00Z" }),
  ];
  const pageTwo = [
    paymentRecord({ id: "pay-2", paging_token: "102", created_at: "2026-12-23T10:02:00Z" }),
    paymentRecord({ id: "pay-1", paging_token: "101", created_at: "2026-12-23T10:01:00Z" }),
  ];
  const { fetchImpl, calls } = fixtureFetch((url) => {
    const cursor = url.searchParams.get("cursor");
    return { body: horizonPage(cursor === "103" ? pageTwo : pageOne) };
  });

  const result = await fetchAccountActivity({
    account: ACCOUNT_A,
    source: "payments",
    limit: 2,
    maxPages: 2,
    fetchImpl,
  });

  assert.equal(calls.length, 2);
  assert.equal(new URL(calls[0]).searchParams.get("cursor"), null);
  assert.equal(new URL(calls[1]).searchParams.get("cursor"), "103");
  assert.equal(result.items.length, 4);
  assert.equal(result.pages, 2);
  assert.equal(result.truncated, true);
  assert.equal(result.nextCursors.payments, "101");
  assert.deepEqual(
    result.items.map((item) => item.id),
    ["pay-4", "pay-3", "pay-2", "pay-1"]
  );
});

test("handles duplicate pages without repeating records or looping", async () => {
  const duplicatePage = [
    paymentRecord({ id: "pay-2", paging_token: "102", created_at: "2026-12-23T10:02:00Z" }),
    paymentRecord({ id: "pay-1", paging_token: "101", created_at: "2026-12-23T10:01:00Z" }),
  ];
  const { fetchImpl, calls } = fixtureFetch(() => ({ body: horizonPage(duplicatePage) }));

  const result = await fetchAccountActivity({
    account: ACCOUNT_A,
    source: "payments",
    limit: 2,
    maxPages: 5,
    fetchImpl,
  });

  assert.equal(calls.length, 2);
  assert.equal(result.items.length, 2);
  assert.equal(result.pages, 2);
  assert.equal(result.truncated, false);
  assert.equal(result.nextCursors.payments, undefined);
});

test("rejects invalid accounts before any Horizon request", async () => {
  let called = false;
  const fetchImpl: FetchLike = async () => {
    called = true;
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({}) };
  };

  await assert.rejects(
    () => fetchAccountActivity({ account: "G-NOT-A-KEY", fetchImpl }),
    (error: unknown) => {
      assert.ok(error instanceof ActivityError);
      assert.equal(error.code, "invalid_account");
      return true;
    }
  );
  assert.equal(called, false);
});

test("surfaces rate-limited responses with Retry-After", async () => {
  const { fetchImpl } = fixtureFetch(() => ({
    status: 429,
    headers: { "retry-after": "30" },
    body: { title: "Rate limit exceeded" },
  }));

  await assert.rejects(
    () => fetchAccountActivity({ account: ACCOUNT_A, source: "payments", fetchImpl }),
    (error: unknown) => {
      assert.ok(error instanceof ActivityError);
      assert.equal(error.code, "rate_limited");
      assert.equal(error.status, undefined);
      assert.equal(error.retryAfterSeconds, 30);
      return true;
    }
  );
});

test("surfaces unavailable Horizon responses", async () => {
  const { fetchImpl } = fixtureFetch(() => ({ status: 503, body: { title: "Service unavailable" } }));

  await assert.rejects(
    () => fetchAccountActivity({ account: ACCOUNT_A, source: "effects", fetchImpl }),
    (error: unknown) => {
      assert.ok(error instanceof ActivityError);
      assert.equal(error.code, "unavailable");
      assert.equal(error.status, 503);
      return true;
    }
  );
});

test("refuses explicit Stellar mainnet Horizon URLs", async () => {
  let called = false;
  const fetchImpl: FetchLike = async () => {
    called = true;
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({}) };
  };

  await assert.rejects(
    () =>
      fetchAccountActivity({
        account: ACCOUNT_A,
        horizonUrl: "https://horizon.stellar.org",
        fetchImpl,
      }),
    (error: unknown) => {
      assert.ok(error instanceof ActivityError);
      assert.equal(error.code, "invalid_network");
      return true;
    }
  );
  assert.equal(called, false);
});
