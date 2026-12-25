#!/usr/bin/env tsx
/**
 * AgentMesh Stellar Testnet identity verification.
 *
 * Validates every account listed in `STELLAR_AGENT_ACCOUNTS` against Horizon
 * on Stellar Testnet:
 *
 *   1. The account exists and is reachable on Horizon.
 *   2. The account data registry contains `agent.name` and `agent.role`.
 *   3. The (name, role) pair matches the expected bootstrap registry.
 *   4. All three accounts are distinct (no duplicate identities).
 *   5. Every expected agent from the bootstrap registry is present.
 *
 * Two output modes:
 *
 *   Human-readable (default): one line per account plus a summary, for
 *   operators reading logs or terminal output.
 *
 *   Machine-readable (`pnpm stellar:verify --json`): a JSON report on stdout
 *   with `ok`, `problemCount`, per-account results, and top-level errors,
 *   suitable for CI consumption. The exit code is 0 when every check passes
 *   and equals the number of problems found otherwise.
 *
 * Only read-only Horizon lookups are performed. No secret values are ever
 * printed and no transactions are submitted to the network.
 */

import { pathToFileURL } from "node:url";
import { config } from "dotenv";
import { discoveryConfig } from "@/lib/config/runtime";
import { Horizon, StrKey } from "@stellar/stellar-sdk";

// Only the directly executed entry point runs the CLI; importing this module
// (e.g. in tests) must not perform network lookups or touch process state.
const isEntryPoint =
  pathToFileURL(process.argv[1] ?? "").href === import.meta.url;

config({ path: ".env.local" });
config();

export interface AgentExpectation {
  name: string;
  role: string;
}

export interface AccountCheck {
  accountId: string;
  ok: boolean;
  name: string | null;
  role: string | null;
  errors: string[];
}

export interface VerifyReport {
  ok: boolean;
  checkedAt: string;
  horizonUrl: string;
  accountCount: number;
  accounts: AccountCheck[];
  errors: string[];
  problemCount: number;
}

const VALID_ROLES = ["researcher", "evaluator", "executor"] as const;

const DEFAULT_EXPECTED_AGENTS: Record<string, AgentExpectation> = {
  "research-alpha": { name: "research-alpha", role: "researcher" },
  "risk-sentinel": { name: "risk-sentinel", role: "evaluator" },
  "execution-node": { name: "execution-node", role: "executor" },
};

function serializeExpectedAgents(expected: Record<string, AgentExpectation>): string {
  return Object.entries(expected)
    .map(([name, { role }]) => `${name}:${role}`)
    .join(",");
}

export function parseExpectedAgents(input?: string): Map<string, AgentExpectation> {
  const expected = new Map<string, AgentExpectation>();
  const source = input ?? "";
  for (const entry of source.split(",")) {
    const pair = entry.trim();
    if (!pair) continue;
    const [name, role] = pair.split(":").map((part) => part.trim());
    if (!name || !role) {
      throw new Error(
        `Invalid STELLAR_EXPECTED_AGENTS entry "${pair}": expected name:role (e.g. ${serializeExpectedAgents(DEFAULT_EXPECTED_AGENTS)})`,
      );
    }
    expected.set(name, { name, role });
  }
  return expected;
}

function decodeDataAttr(account: Horizon.AccountResponse, key: string): string | null {
  const raw = account.data_attr?.[key];
  if (typeof raw !== "string" || raw.length === 0) return null;
  try {
    const decoded = Buffer.from(raw, "base64").toString("utf8");
    return decoded.length === 0 ? null : decoded;
  } catch {
    return null;
  }
}

export function checkAccount(
  accountId: string,
  account: Horizon.AccountResponse | null,
  expected: AgentExpectation | undefined,
): AccountCheck {
  const errors: string[] = [];
  let name: string | null = null;
  let role: string | null = null;

  if (!account) {
    return { accountId, ok: false, name: null, role: null, errors: ["account not found on Horizon"] };
  }

  const metadataUnreadable = account.data_attr === null || account.data_attr === undefined;
  if (metadataUnreadable) {
    return {
      accountId,
      ok: false,
      name: null,
      role: null,
      errors: ["agent metadata (data_attr) is unreadable"],
    };
  }

  name = decodeDataAttr(account, "agent.name");
  if (!name) errors.push("Missing agent.name metadata");

  role = decodeDataAttr(account, "agent.role");
  if (!role) errors.push("Missing agent.role metadata");

  if (role !== null && !VALID_ROLES.includes(role as (typeof VALID_ROLES)[number])) {
    errors.push(`Invalid agent.role "${role}"`);
  }

  if (expected) {
    if (name !== null && name !== expected.name) {
      errors.push(`Expected agent name "${expected.name}", found "${name}"`);
    }
    if (role !== null && role !== expected.role) {
      errors.push(`Expected role "${expected.role}" for "${expected.name}", found "${role ?? "missing"}"`);
    }
  }

  return { accountId, ok: errors.length === 0, name, role, errors };
}

export async function verifyTestnetIdentities(
  server: Horizon.Server,
  accountIds: string[],
  expected: Map<string, AgentExpectation>,
): Promise<VerifyReport> {
  const topErrors: string[] = [];

  if (accountIds.length !== 3) {
    topErrors.push(`Expected exactly 3 agent accounts in STELLAR_AGENT_ACCOUNTS, found ${accountIds.length}`);
  }

  const duplicateIds = [...new Set(accountIds.filter((id, index) => accountIds.indexOf(id) !== index))];
  if (duplicateIds.length) {
    topErrors.push(`Duplicate agent accounts: ${duplicateIds.join(", ")}`);
  }

  // Process each unique account once, in first-seen order. One failing
  // account never stops the remaining accounts from being checked.
  const uniqueIds = [...new Set(accountIds)];
  const accounts: AccountCheck[] = [];
  const seenNames = new Set<string>();
  const matchedNames = new Set<string>();

  for (const accountId of uniqueIds) {
    let account: Horizon.AccountResponse | null = null;
    let loadError: string | null = null;
    try {
      account = await server.loadAccount(accountId);
    } catch (error) {
      // Unavailable account: record the failure and continue with the rest.
      loadError = error instanceof Error ? error.message : String(error);
    }
    const check = checkAccount(accountId, account, undefined);
    if (loadError) check.errors.unshift(`Horizon lookup failed: ${loadError}`);
    accounts.push(check);

    if (!check.ok) continue;

    // Registry matching: name must be known, in the expected role, and unique.
    if (!expected.has(check.name!)) {
      check.errors.push(`Unexpected identity "${check.name}" not in the expected agent registry`);
      check.ok = false;
    } else {
      const expectation = expected.get(check.name!)!;
      if (check.role !== expectation.role) {
        check.errors.push(`Expected role "${expectation.role}" for "${check.name}", found "${check.role}"`);
        check.ok = false;
      } else {
        matchedNames.add(check.name!);
      }
    }

    if (seenNames.has(check.name!)) {
      check.errors.push(`Duplicate agent identity "${check.name}"`);
      check.ok = false;
    }
    seenNames.add(check.name!);
  }

  for (const [name] of expected) {
    if (!matchedNames.has(name)) {
      topErrors.push(`Expected agent "${name}" was not found among the configured accounts`);
    }
  }

  const problemCount = topErrors.length + accounts.filter((check) => !check.ok).length;

  return {
    ok: problemCount === 0,
    checkedAt: new Date().toISOString(),
    horizonUrl: new URL(process.env.STELLAR_HORIZON_URL ?? "https://horizon-testnet.stellar.org").origin,
    accountCount: accountIds.length,
    accounts,
    errors: topErrors,
    problemCount,
  };
}

export function formatReport(report: VerifyReport): string {
  const lines: string[] = [];
  lines.push(`Stellar Testnet identity verification (${report.horizonUrl})`);
  for (const check of report.accounts) {
    const status = check.ok ? "OK" : "FAIL";
    const detail = check.ok
      ? `${check.name} / ${check.role}`
      : check.errors.join("; ");
    lines.push(`  [${status}] ${check.accountId} — ${detail}`);
  }
  for (const error of report.errors) {
    lines.push(`  [CONFIG] ${error}`);
  }
  lines.push(
    report.ok
      ? "All AgentMesh identities resolve on Stellar Testnet."
      : `${report.problemCount} problem(s) found.`,
  );
  return lines.join("\n");
}

export function formatJsonReport(report: VerifyReport): string {
  return JSON.stringify(
    {
      ok: report.ok,
      checkedAt: report.checkedAt,
      horizonUrl: report.horizonUrl,
      problemCount: report.problemCount,
      accounts: report.accounts.map((check) => ({
        accountId: check.accountId,
        ok: check.ok,
        name: check.name,
        role: check.role,
        errors: check.errors,
      })),
      errors: report.errors,
    },
    null,
    2,
  );
}

async function main(): Promise<void> {
  const { horizonUrl } = discoveryConfig(process.env);
  const accountIds = (process.env.STELLAR_AGENT_ACCOUNTS ?? "")
    .split(",")
    .map((account) => account.trim())
    .filter(Boolean);

  if (accountIds.some((id) => !StrKey.isValidEd25519PublicKey(id))) {
    process.stderr.write("STELLAR_AGENT_ACCOUNTS must contain public G-addresses only.\n");
    process.exitCode = 1;
    return;
  }

  let expected: Map<string, AgentExpectation>;
  try {
    expected = process.env.STELLAR_EXPECTED_AGENTS
      ? parseExpectedAgents(process.env.STELLAR_EXPECTED_AGENTS)
      : new Map(Object.entries(DEFAULT_EXPECTED_AGENTS));
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
    return;
  }

  const server = new Horizon.Server(horizonUrl);
  const report = await verifyTestnetIdentities(server, accountIds, expected);

  const json = process.argv.includes("--json");
  process.stdout.write(`${json ? formatJsonReport(report) : formatReport(report)}\n`);

  // Meaningful exit code: 0 when everything passes, otherwise the number of
  // problems found (capped so it remains a valid process exit code).
  process.exitCode = report.problemCount === 0 ? 0 : Math.min(report.problemCount, 254);
}

if (isEntryPoint) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
