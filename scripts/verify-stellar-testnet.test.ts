import assert from "node:assert/strict";
import test from "node:test";
import { Horizon } from "@stellar/stellar-sdk";
import {
  checkAccount,
  parseExpectedAgents,
  verifyTestnetIdentities,
  formatJsonReport,
  type AgentExpectation,
  type VerifyReport,
} from "./verify-stellar-testnet";

function agentAccount(accountId: string, name: string, role: string): Horizon.AccountResponse {
  return {
    account_id: accountId,
    data_attr: {
      "agent.name": Buffer.from(name).toString("base64"),
      "agent.role": Buffer.from(role).toString("base64"),
    },
  } as unknown as Horizon.AccountResponse;
}

function serverWith(
  fixtures: Record<string, Horizon.AccountResponse | Error>,
): Horizon.Server {
  return {
    loadAccount: async (accountId: string) => {
      const entry = fixtures[accountId];
      if (entry instanceof Error) throw entry;
      return entry;
    },
  } as unknown as Horizon.Server;
}

function expectedRegistry(): Map<string, AgentExpectation> {
  return new Map([
    ["research-alpha", { name: "research-alpha", role: "researcher" }],
    ["risk-sentinel", { name: "risk-sentinel", role: "evaluator" }],
    ["execution-node", { name: "execution-node", role: "executor" }],
  ]);
}

function okChecks(report: VerifyReport): void {
  assert.equal(report.ok, true);
  assert.equal(report.problemCount, 0);
  for (const check of report.accounts) {
    assert.equal(check.ok, true);
    assert.equal(check.errors.length, 0);
  }
}

test("verify: all three valid testnet accounts pass with expected names and roles", async () => {
  const server = serverWith({
    Gresearch: agentAccount("Gresearch", "research-alpha", "researcher"),
    Grisk: agentAccount("Grisk", "risk-sentinel", "evaluator"),
    Gexec: agentAccount("Gexec", "execution-node", "executor"),
  });

  const report = await verifyTestnetIdentities(
    server,
    ["Gresearch", "Grisk", "Gexec"],
    expectedRegistry(),
  );

  okChecks(report);
  assert.equal(report.accounts.length, 3);
  assert.equal(report.accounts[0]?.name, "research-alpha");
  assert.equal(report.accounts[1]?.role, "evaluator");
  assert.equal(report.accounts[2]?.accountId, "Gexec");
});

test("verify: duplicate identities are reported without exiting early", async () => {
  const server = serverWith({
    Gresearch: agentAccount("Gresearch", "research-alpha", "researcher"),
    Grisk: agentAccount("Grisk", "risk-sentinel", "evaluator"),
    Gexec: agentAccount("Gexec", "execution-node", "executor"),
  });

  const report = await verifyTestnetIdentities(
    server,
    ["Gresearch", "Gresearch", "Gexec"],
    expectedRegistry(),
  );

  assert.equal(report.ok, false);
  assert.ok(report.errors.some((error) => error.includes("Duplicate")), "expected a duplicate-account error");
  // The remaining unique accounts are still checked.
  assert.equal(report.accounts.length, 2);
  const byId = Object.fromEntries(report.accounts.map((c) => [c.accountId, c]));
  assert.equal(byId["Gexec"]?.ok, true);
  assert.ok(report.problemCount > 0);
});

test("verify: duplicate identity names are reported", async () => {
  const server = serverWith({
    Gresearch: agentAccount("Gresearch", "research-alpha", "researcher"),
    Grisk: agentAccount("Grisk", "research-alpha", "evaluator"),
    Gexec: agentAccount("Gexec", "execution-node", "executor"),
  });

  const report = await verifyTestnetIdentities(server, ["Gresearch", "Grisk", "Gexec"], expectedRegistry());

  assert.equal(report.ok, false);
  const byId = Object.fromEntries(report.accounts.map((c) => [c.accountId, c]));
  assert.equal(byId["Grisk"]?.ok, false);
  assert.ok(byId["Grisk"]?.errors.some((error) => error.includes("Duplicate agent identity")));
  assert.ok(report.errors.some((error) => error.includes("risk-sentinel")));
});

test("verify: missing metadata fields are reported per account", async () => {
  const missingName = { account_id: "Gnoname", data_attr: { "agent.role": Buffer.from("researcher").toString("base64") } } as unknown as Horizon.AccountResponse;
  const missingRole = { account_id: "Gnorole", data_attr: { "agent.name": Buffer.from("risk-sentinel").toString("base64") } } as unknown as Horizon.AccountResponse;
  const server = serverWith({
    Gnoname: missingName,
    Gnorole: missingRole,
    Gexec: agentAccount("Gexec", "execution-node", "executor"),
  });

  const report = await verifyTestnetIdentities(server, ["Gnoname", "Gnorole", "Gexec"], expectedRegistry());

  assert.equal(report.ok, false);
  const byId = Object.fromEntries(report.accounts.map((c) => [c.accountId, c]));
  assert.equal(byId["Gnoname"]?.ok, false);
  assert.ok(byId["Gnoname"]?.errors.some((error) => error.includes("agent.name")));
  assert.equal(byId["Gnorole"]?.ok, false);
  assert.ok(byId["Gnorole"]?.errors.some((error) => error.includes("agent.role")));
  assert.equal(byId["Gexec"]?.ok, true);
});

test("verify: wrong roles are reported per account", async () => {
  const server = serverWith({
    Gresearch: agentAccount("Gresearch", "research-alpha", "executor"),
    Grisk: agentAccount("Grisk", "risk-sentinel", "evaluator"),
    Gexec: agentAccount("Gexec", "execution-node", "executor"),
  });

  const report = await verifyTestnetIdentities(server, ["Gresearch", "Grisk", "Gexec"], expectedRegistry());

  assert.equal(report.ok, false);
  const byId = Object.fromEntries(report.accounts.map((c) => [c.accountId, c]));
  assert.equal(byId["Gresearch"]?.ok, false);
  assert.ok(byId["Gresearch"]?.errors.some((error) => error.includes("role")));
});

test("verify: unreadable metadata is reported as malformed", async () => {
  const unreadable = { account_id: "Gbad", data_attr: undefined } as unknown as Horizon.AccountResponse;
  const server = serverWith({
    Gbad: unreadable,
    Grisk: agentAccount("Grisk", "risk-sentinel", "evaluator"),
    Gexec: agentAccount("Gexec", "execution-node", "executor"),
  });

  const report = await verifyTestnetIdentities(server, ["Gbad", "Grisk", "Gexec"], expectedRegistry());

  assert.equal(report.ok, false);
  const byId = Object.fromEntries(report.accounts.map((c) => [c.accountId, c]));
  assert.equal(byId["Gbad"]?.ok, false);
  assert.ok(byId["Gbad"]?.errors.some((error) => error.includes("metadata")));
  assert.equal(byId["Grisk"]?.ok, true);
});

test("verify: a single unavailable account does not stop the other accounts", async () => {
  const down = new Error("Horizon unavailable: 503");
  const server = serverWith({
    Gresearch: down,
    Grisk: agentAccount("Grisk", "risk-sentinel", "evaluator"),
    Gexec: agentAccount("Gexec", "execution-node", "executor"),
  });

  const report = await verifyTestnetIdentities(server, ["Gresearch", "Grisk", "Gexec"], expectedRegistry());

  assert.equal(report.ok, false);
  // One unavailable account plus the expected research-alpha agent it could
  // not confirm.
  assert.equal(report.problemCount, 2);
  const byId = Object.fromEntries(report.accounts.map((c) => [c.accountId, c]));
  assert.equal(byId["Gresearch"]?.ok, false);
  assert.ok(byId["Gresearch"]?.errors.some((error) => error.includes("Horizon lookup failed")));
  assert.equal(byId["Grisk"]?.ok, true);
  assert.equal(byId["Gexec"]?.ok, true);
});

test("verify: unknown account name is rejected even when the role is valid", async () => {
  const server = serverWith({
    Gstranger: agentAccount("Gstranger", "stranger-agent", "researcher"),
    Grisk: agentAccount("Grisk", "risk-sentinel", "evaluator"),
    Gexec: agentAccount("Gexec", "execution-node", "executor"),
  });

  const report = await verifyTestnetIdentities(server, ["Gstranger", "Grisk", "Gexec"], expectedRegistry());

  assert.equal(report.ok, false);
  const byId = Object.fromEntries(report.accounts.map((c) => [c.accountId, c]));
  assert.ok(byId["Gstranger"]?.errors.some((error) => error.includes("Unexpected identity")));
  assert.ok(report.errors.some((error) => error.includes("research-alpha")));
});

test("verify: machine-readable JSON report contains the full result", async () => {
  const server = serverWith({
    Gresearch: agentAccount("Gresearch", "research-alpha", "researcher"),
    Grisk: agentAccount("Grisk", "risk-sentinel", "evaluator"),
    Gexec: agentAccount("Gexec", "execution-node", "executor"),
  });

  const report = await verifyTestnetIdentities(server, ["Gresearch", "Grisk", "Gexec"], expectedRegistry());
  const json = formatJsonReport(report);
  const parsed = JSON.parse(json);

  assert.equal(parsed.ok, true);
  assert.equal(parsed.problemCount, 0);
  assert.equal(typeof parsed.checkedAt, "string");
  assert.equal(parsed.horizonUrl, "https://horizon-testnet.stellar.org");
  assert.equal(parsed.accounts.length, 3);
  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.accounts[0]?.errors.length, 0);
});

test("verify: json report surfaces problems with a non-zero problem count", async () => {
  const server = serverWith({
    Gbad: { account_id: "Gbad", data_attr: undefined } as unknown as Horizon.AccountResponse,
    Grisk: agentAccount("Grisk", "risk-sentinel", "evaluator"),
    Gexec: agentAccount("Gexec", "execution-node", "executor"),
  });

  const report = await verifyTestnetIdentities(server, ["Gbad", "Grisk", "Gexec"], expectedRegistry());
  const parsed = JSON.parse(formatJsonReport(report));

  assert.equal(parsed.ok, false);
  // One malformed account plus the research-alpha agent it could not confirm.
  assert.equal(parsed.problemCount, 2);
  assert.equal(parsed.accounts[0]?.ok, false);
});

test("verify: parseExpectedAgents parses the bootstrap registry format", () => {
  const expected = parseExpectedAgents("research-alpha:researcher,risk-sentinel:evaluator,execution-node:executor");
  assert.equal(expected.size, 3);
  assert.deepEqual(expected.get("research-alpha"), { name: "research-alpha", role: "researcher" });
  assert.deepEqual(expected.get("risk-sentinel"), { name: "risk-sentinel", role: "evaluator" });
  assert.deepEqual(expected.get("execution-node"), { name: "execution-node", role: "executor" });
});

test("verify: parseExpectedAgents rejects malformed entries", () => {
  assert.throws(() => parseExpectedAgents("research-alpha"), /name:role/);
  assert.throws(() => parseExpectedAgents(":"), /name:role/);
  assert.equal(parseExpectedAgents(undefined).size, 0);
  assert.equal(parseExpectedAgents("").size, 0);
});

test("verify: checkAccount reports a healthy account", () => {
  const check = checkAccount(
    "Gresearch",
    agentAccount("Gresearch", "research-alpha", "researcher"),
    { name: "research-alpha", role: "researcher" },
  );
  assert.equal(check.ok, true);
  assert.equal(check.name, "research-alpha");
  assert.equal(check.role, "researcher");
});
