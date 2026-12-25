import assert from "node:assert/strict";
import test from "node:test";
import { Keypair, Networks } from "@stellar/stellar-sdk";
import { checkReadiness, type ReadinessReport } from "./readiness";

const accounts = {
  researcher: Keypair.random().publicKey(),
  evaluator: Keypair.random().publicKey(),
  executor: Keypair.random().publicKey(),
};
const HORIZON = "https://horizon.fixture.example";
const env = {
  GROQ_API_KEY: "fixture-groq-key",
  STELLAR_HORIZON_URL: HORIZON,
  STELLAR_AGENT_ACCOUNTS: Object.values(accounts).join(","),
  STELLAR_EXECUTOR_SECRET: Keypair.random().secret(),
  STELLAR_EXECUTION_DESTINATION: Keypair.random().publicKey(),
};

type Reply = () => Response | Promise<Response>;
const stalled: Reply = () => new Promise<Response>(() => {});

/** Healthy stack; `overrides` replaces the reply for URLs with a given suffix. */
function fixture(overrides: Record<string, Reply> = {}) {
  const urls: string[] = [];
  const fetchStub = (async (input, init) => {
    const url = String(input);
    urls.push(url);
    assert.equal(init?.method, undefined, "probes must be plain GET requests");
    for (const [suffix, reply] of Object.entries(overrides)) {
      if (url.endsWith(suffix)) return reply();
    }
    for (const [role, account] of Object.entries(accounts)) {
      if (url === `${HORIZON}/accounts/${account}`) {
        return Response.json({
          data: { "agent.role": Buffer.from(role).toString("base64") },
        });
      }
    }
    if (url === `${HORIZON}/`) {
      return Response.json({ network_passphrase: Networks.TESTNET });
    }
    if (url.endsWith("/topology")) return Response.json({ peers: [] });
    throw new Error(`Unexpected request: ${url}`);
  }) as typeof fetch;
  return { fetch: fetchStub, urls };
}

function get(report: ReadinessReport, name: string) {
  const check = report.checks.find((candidate) => candidate.name === name);
  assert.ok(check, `missing check ${name}`);
  return check;
}

test("a healthy stack is ready, without contacting AXL or a model provider", async () => {
  const stack = fixture();
  const report = await checkReadiness({ env, fetch: stack.fetch });
  assert.equal(report.ready, true);
  assert.deepEqual(
    report.checks.map(({ name, status, required }) => [name, status, required]),
    [
      ["provider", "ok", true],
      ["settlement", "ok", true],
      ["testnet", "ok", true],
      ["agents", "ok", true],
    ]
  );
  assert.equal(stack.urls.length, 4);
  assert.ok(stack.urls.every((url) => url.startsWith(HORIZON)));
});

test("missing provider configuration blocks readiness on its own", async () => {
  const report = await checkReadiness({
    env: { ...env, GROQ_API_KEY: "  " },
    fetch: fixture().fetch,
  });
  assert.equal(report.ready, false);
  assert.equal(get(report, "provider").status, "fail");
  assert.match(get(report, "provider").action ?? "", /GROQ_API_KEY or ANTHROPIC_API_KEY/);
  assert.equal(get(report, "testnet").status, "ok");
  assert.equal(get(report, "agents").status, "ok");
});

test("partial discovery that loses a role blocks readiness", async () => {
  const report = await checkReadiness({
    env,
    fetch: fixture({ [accounts.evaluator]: () => new Response("", { status: 404 }) }).fetch,
  });
  assert.equal(report.ready, false);
  const agents = get(report, "agents");
  assert.equal(agents.status, "fail");
  assert.match(agents.detail, /2 of 3.*account 2 returned HTTP 404.*Missing roles: evaluator/);
});

test("partial discovery that keeps every role is only a warning", async () => {
  const report = await checkReadiness({
    env: { ...env, STELLAR_AGENT_ACCOUNTS: `${env.STELLAR_AGENT_ACCOUNTS},not-an-account` },
    fetch: fixture().fetch,
  });
  assert.equal(report.ready, true);
  assert.equal(get(report, "agents").status, "warn");
  assert.match(get(report, "agents").detail, /3 of 4/);
});

test("unconfigured agents are not masked by the demo fallback", async () => {
  const report = await checkReadiness({
    env: { ...env, STELLAR_AGENT_ACCOUNTS: "" },
    fetch: fixture().fetch,
  });
  assert.equal(report.ready, false);
  assert.equal(get(report, "agents").status, "fail");
});

test("a stalled dependency is bounded and leaves other checks intact", async () => {
  const startedAt = performance.now();
  const report = await checkReadiness({
    env,
    timeoutMs: 50,
    // The stub ignores the abort signal, so this also covers the hard deadline.
    fetch: fixture({ [`${HORIZON}/`]: stalled }).fetch,
  });
  assert.ok(performance.now() - startedAt < 2_000);
  assert.equal(report.ready, false);
  assert.match(get(report, "testnet").detail, /timed out after 50 ms/);
  assert.equal(get(report, "agents").status, "ok");
});

test("a response body that stalls after the headers is bounded", async () => {
  const report = await checkReadiness({
    env,
    timeoutMs: 50,
    fetch: fixture({ [`${HORIZON}/`]: () => new Response(new ReadableStream()) }).fetch,
  });
  assert.match(get(report, "testnet").detail, /timed out/);
});

test("AXL downtime blocks readiness only when AXL is required", async () => {
  const down: Reply = () => Promise.reject(new TypeError("fetch failed"));
  for (const [axl, ready] of [["optional", true], ["required", false]] as const) {
    const report = await checkReadiness({
      env,
      axl,
      fetch: fixture({ ":9002/topology": down }).fetch,
    });
    assert.equal(report.ready, ready);
    assert.equal(get(report, "axl").status, "fail");
    assert.equal(get(report, "axl").required, axl === "required");
    assert.match(get(report, "axl").detail, /orchestrator node is unreachable/);
  }
});

test("a Horizon server on another network blocks readiness", async () => {
  const report = await checkReadiness({
    env,
    fetch: fixture({
      [`${HORIZON}/`]: () => Response.json({ network_passphrase: Networks.PUBLIC }),
    }).fetch,
  });
  assert.equal(report.ready, false);
  assert.match(get(report, "testnet").detail, /not on Stellar Testnet/);
});

test("invalid settlement configuration is reported by variable name", async () => {
  const report = await checkReadiness({
    env: { ...env, STELLAR_EXECUTOR_SECRET: "S-bad", STELLAR_EXECUTION_AMOUNT_XLM: "0" },
    fetch: fixture().fetch,
  });
  assert.equal(report.ready, false);
  assert.equal(
    get(report, "settlement").detail,
    "Missing or invalid: STELLAR_EXECUTOR_SECRET, STELLAR_EXECUTION_AMOUNT_XLM."
  );
});

test("reports never contain environment values", async () => {
  const secrets = {
    GROQ_API_KEY: "leak-groq",
    ANTHROPIC_API_KEY: "leak-anthropic",
    STELLAR_HORIZON_URL: "https://leak-user:leak-pass@leak-host.example",
    STELLAR_AGENT_ACCOUNTS: `leak-account,${accounts.researcher}`,
    STELLAR_EXECUTOR_SECRET: "leak-seed",
    STELLAR_EXECUTION_DESTINATION: "leak-destination",
    STELLAR_EXECUTION_AMOUNT_XLM: "leak-amount",
  };
  const failing = (async (input) => {
    throw new Error(`request to ${String(input)} failed`);
  }) as typeof fetch;
  for (const report of [
    await checkReadiness({ env: secrets, fetch: failing, axl: "required" }),
    await checkReadiness({ env, fetch: fixture().fetch, axl: "required" }),
  ]) {
    const output = JSON.stringify(report);
    assert.doesNotMatch(output, /leak-/);
    for (const value of [...Object.values(env), ...Object.values(accounts)]) {
      assert.ok(!output.includes(value));
    }
  }
});
