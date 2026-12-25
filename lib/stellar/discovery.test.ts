import assert from "node:assert/strict";
import test, { beforeEach, mock } from "node:test";
import { Keypair, NotFoundError } from "@stellar/stellar-sdk";
import { GET } from "@/app/api/agents/route";
import { MOCK_AGENTS } from "@/lib/mock/seed";
import type { Agent } from "@/lib/types";
import { fetchRetry, mergeRetry, type RegistryDiscovery } from "./discovery";
import { discoverAgents, discoverRegistry } from "./registry";

const [A, B, C] = Array.from({ length: 3 }, () => Keypair.random().publicKey());
const accounts = [A, B, C];

function agent(stellarAccount: string): Agent {
  return { ...MOCK_AGENTS[0], name: `agent-${accounts.indexOf(stellarAccount)}`, stellarAccount };
}

/** Loader that resolves every account except those given an error. */
function loader(errors: Record<string, Error> = {}) {
  return async (account: string) => {
    if (errors[account]) throw errors[account];
    return agent(account);
  };
}

const UPSTREAM = "upstream-detail https://internal.example";

beforeEach(() => {
  mock.restoreAll();
  mock.method(console, "error", () => {});
  mock.method(console, "warn", () => {});
});

test("mixed success returns healthy agents with every account's outcome", async () => {
  const result = await discoverRegistry({
    accounts,
    load: loader({ [B]: new NotFoundError(UPSTREAM, {}), [C]: new Error(UPSTREAM) }),
  });
  assert.deepEqual(result.agents, [agent(A)]);
  assert.deepEqual(result.discovery, {
    status: "partial",
    outcomes: [
      { position: 1, stellarAccount: A, status: "resolved" },
      { position: 2, stellarAccount: B, status: "failed", reason: "not_found" },
      { position: 3, stellarAccount: C, status: "failed", reason: "unavailable" },
    ],
  });
  assert.ok(!JSON.stringify(result).includes("upstream-detail"));
});

test("a complete outage returns no agents rather than demo identities", async () => {
  const down = new Error(UPSTREAM);
  const result = await discoverRegistry({
    accounts,
    load: loader({ [A]: down, [B]: down, [C]: down }),
  });
  assert.deepEqual(result.agents, []);
  assert.equal(result.discovery.status, "failed");
  assert.equal(result.discovery.outcomes.length, 3);
});

test("missing configuration is reported as a demo, not as discovery", async () => {
  const result = await discoverRegistry({ accounts: [] });
  assert.deepEqual(result, {
    agents: MOCK_AGENTS,
    discovery: { status: "demo", outcomes: [] },
  });
});

test("a stalled lookup times out without holding back healthy agents", async () => {
  const result = await discoverRegistry({
    accounts,
    timeoutMs: 20,
    load: (account) => (account === B ? new Promise<Agent>(() => {}) : loader()(account)),
  });
  assert.equal(result.agents.length, 2);
  assert.deepEqual(result.discovery.outcomes[1], {
    position: 2,
    stellarAccount: B,
    status: "failed",
    reason: "timeout",
  });
});

test("an invalid entry is never echoed or logged, even if it is a seed", async () => {
  const seed = Keypair.random().secret();
  const log = mock.method(console, "error", () => {});
  const result = await discoverRegistry({ accounts: [A, seed], load: loader() });
  assert.deepEqual(result.discovery.outcomes[1], {
    position: 2,
    stellarAccount: null,
    status: "failed",
    reason: "invalid_account",
  });
  assert.ok(!JSON.stringify(result).includes(seed));
  assert.ok(!JSON.stringify(log.mock.calls.map((call) => call.arguments)).includes(seed));
});

test("a retry restores only the requested identity and keeps configured order", async () => {
  const down = new Error(UPSTREAM);
  const initial = await discoverRegistry({ accounts, load: loader({ [A]: down, [C]: down }) });
  const read: string[] = [];
  const retry = await discoverRegistry({
    accounts,
    only: A,
    load: async (account) => {
      read.push(account);
      return agent(account);
    },
  });
  assert.ok(retry);
  assert.deepEqual(read, [A]);

  const merged = mergeRetry(initial, A, retry);
  assert.deepEqual(merged.agents, [agent(A), agent(B)]);
  assert.equal(merged.agents[1], initial.agents[0], "the healthy agent is untouched");
  assert.equal(merged.discovery.status, "partial");
  assert.deepEqual(
    merged.discovery.outcomes.map(({ status }) => status),
    ["resolved", "resolved", "failed"]
  );
});

test("a retry that fails again updates the reason and keeps healthy agents", async () => {
  const initial = await discoverRegistry({ accounts, load: loader({ [B]: new Error() }) });
  const retry = await discoverRegistry({
    accounts,
    only: B,
    load: loader({ [B]: new NotFoundError("", {}) }),
  });
  assert.ok(retry);
  const merged = mergeRetry(initial, B, retry);
  assert.deepEqual(merged.agents, initial.agents);
  assert.deepEqual(merged.discovery.outcomes[1], retry.discovery.outcomes[0]);
});

test("the client reads outcomes from a 503 and rejects other bodies", async () => {
  const body: RegistryDiscovery = {
    agents: [],
    discovery: {
      status: "failed",
      outcomes: [{ position: 1, stellarAccount: A, status: "failed", reason: "timeout" }],
    },
  };
  const reply = (value: unknown, status: number) =>
    (async () => Response.json(value, { status })) as typeof fetch;
  assert.deepEqual(await fetchRetry(A, reply(body, 503)), body);
  await assert.rejects(fetchRetry(A, reply({ error: "account_not_configured" }, 404)));
});

test("GET /api/agents keeps `agents` and maps outcomes to HTTP statuses", async (t) => {
  const saved = process.env.STELLAR_AGENT_ACCOUNTS;
  t.after(() => {
    if (saved === undefined) delete process.env.STELLAR_AGENT_ACCOUNTS;
    else process.env.STELLAR_AGENT_ACCOUNTS = saved;
  });
  const url = "http://localhost/api/agents";

  process.env.STELLAR_AGENT_ACCOUNTS = "";
  const demo = await GET(new Request(url));
  assert.equal(demo.status, 200);
  assert.deepEqual(((await demo.json()) as RegistryDiscovery).agents, MOCK_AGENTS);
  assert.equal((await GET(new Request(`${url}?account=${A}`))).status, 404);

  process.env.STELLAR_AGENT_ACCOUNTS = "invalid";
  const failed = await GET(new Request(url));
  assert.equal(failed.status, 503);
  assert.deepEqual(((await failed.json()) as RegistryDiscovery).agents, []);
  await assert.rejects(discoverAgents(), /No configured Stellar testnet agent account/);
});
