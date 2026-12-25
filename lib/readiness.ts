/**
 * Read-only readiness checks shared by GET /ready and `pnpm stack:doctor`.
 *
 * Reports may be public. Refer to environment variables by name only, and never
 * include their values or raw error messages, which can contain them.
 */
import { Keypair, Networks, StrKey } from "@stellar/stellar-sdk";
import { AGENT_MESH } from "@/lib/constants";
import { parseAgentAccount } from "@/lib/stellar/agent-profile";
import { AgentRoleSchema } from "@/lib/types";

export type AxlMode = "off" | "optional" | "required";

type Outcome = {
  status: "ok" | "warn" | "fail";
  detail: string;
  action?: string;
};

export type ReadinessCheck = Outcome & {
  name: "provider" | "settlement" | "testnet" | "agents" | "axl";
  required: boolean;
  durationMs: number;
};

export type ReadinessReport = {
  ready: boolean;
  network: "stellar-testnet";
  checkedAt: string;
  checks: ReadinessCheck[];
};

export type ReadinessOptions = {
  axl?: AxlMode;
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  timeoutMs?: number;
};

type GetJson = (url: string) => Promise<unknown>;

const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_HORIZON_URL = "https://horizon-testnet.stellar.org";
const HORIZON_ACTION =
  "Check STELLAR_HORIZON_URL and outbound network access, then retry.";

/** A failure whose message is safe to publish. */
class ProbeError extends Error {}

export async function checkReadiness(
  options: ReadinessOptions = {}
): Promise<ReadinessReport> {
  const env = options.env ?? process.env;
  const axl = options.axl ?? "off";
  const getJson = boundedGetJson(
    options.fetch ?? fetch,
    options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  );

  const checks = [
    run("provider", true, () => checkProvider(env)),
    run("settlement", true, () => checkSettlement(env)),
    run("testnet", true, () => checkTestnet(env, getJson)),
    run("agents", true, () => checkAgents(env, getJson)),
  ];
  if (axl !== "off") {
    checks.push(run("axl", axl === "required", () => checkAxl(getJson)));
  }

  const results = await Promise.all(checks);
  return {
    ready: results.every((check) => !check.required || check.status !== "fail"),
    network: AGENT_MESH.network,
    checkedAt: new Date().toISOString(),
    checks: results,
  };
}

async function run(
  name: ReadinessCheck["name"],
  required: boolean,
  check: () => Outcome | Promise<Outcome>
): Promise<ReadinessCheck> {
  const startedAt = performance.now();
  let outcome: Outcome;
  try {
    outcome = await check();
  } catch {
    outcome = { status: "fail", detail: "The check failed unexpectedly." };
  }
  return {
    name,
    required,
    ...outcome,
    durationMs: Math.round(performance.now() - startedAt),
  };
}

function checkProvider(env: NonNullable<ReadinessOptions["env"]>): Outcome {
  // Same precedence as callClaude: Groq wins when both keys are set.
  const provider = env.GROQ_API_KEY?.trim()
    ? "Groq"
    : env.ANTHROPIC_API_KEY?.trim()
      ? "Anthropic"
      : undefined;
  if (!provider) {
    return {
      status: "fail",
      detail: "No LLM provider is configured.",
      action: "Set GROQ_API_KEY or ANTHROPIC_API_KEY and restart the backend.",
    };
  }
  return { status: "ok", detail: `${provider} is configured (key not validated).` };
}

function checkSettlement(env: NonNullable<ReadinessOptions["env"]>): Outcome {
  const invalid: string[] = [];
  try {
    Keypair.fromSecret(env.STELLAR_EXECUTOR_SECRET ?? "");
  } catch {
    invalid.push("STELLAR_EXECUTOR_SECRET");
  }
  if (!StrKey.isValidEd25519PublicKey(env.STELLAR_EXECUTION_DESTINATION ?? "")) {
    invalid.push("STELLAR_EXECUTION_DESTINATION");
  }
  const amount = env.STELLAR_EXECUTION_AMOUNT_XLM ?? "0.0000001";
  if (!/^\d+(\.\d{1,7})?$/.test(amount) || Number(amount) <= 0) {
    invalid.push("STELLAR_EXECUTION_AMOUNT_XLM");
  }
  if (invalid.length > 0) {
    return {
      status: "fail",
      detail: `Missing or invalid: ${invalid.join(", ")}.`,
      action: "Correct these variables, or run pnpm stellar:bootstrap locally.",
    };
  }
  return { status: "ok", detail: "Settlement configuration is well formed." };
}

async function checkTestnet(
  env: NonNullable<ReadinessOptions["env"]>,
  getJson: GetJson
): Promise<Outcome> {
  const horizon = horizonUrl(env);
  if (!horizon) return invalidHorizonUrl();

  let root: { network_passphrase?: unknown } | null;
  try {
    root = (await getJson(`${horizon}/`)) as typeof root;
  } catch (error) {
    return {
      status: "fail",
      detail: `Horizon ${describe(error)}.`,
      action: HORIZON_ACTION,
    };
  }
  if (root?.network_passphrase !== Networks.TESTNET) {
    return {
      status: "fail",
      detail: "The configured Horizon server is not on Stellar Testnet.",
      action: `Set STELLAR_HORIZON_URL to ${DEFAULT_HORIZON_URL}.`,
    };
  }
  return { status: "ok", detail: "Horizon is reachable on Stellar Testnet." };
}

async function checkAgents(
  env: NonNullable<ReadinessOptions["env"]>,
  getJson: GetJson
): Promise<Outcome> {
  const accounts = (env.STELLAR_AGENT_ACCOUNTS ?? "")
    .split(",")
    .map((account) => account.trim())
    .filter(Boolean);
  if (accounts.length === 0) {
    // discoverAgents() would return demo identities here; that is not readiness.
    return {
      status: "fail",
      detail: "No agent accounts are configured.",
      action: "Set STELLAR_AGENT_ACCOUNTS, or run pnpm stellar:bootstrap locally.",
    };
  }
  const horizon = horizonUrl(env);
  if (!horizon) return invalidHorizonUrl();

  const settled = await Promise.allSettled(
    accounts.map(async (account) => {
      if (!StrKey.isValidEd25519PublicKey(account)) {
        throw new ProbeError("is not a valid public key");
      }
      const response = (await getJson(`${horizon}/accounts/${account}`)) as {
        data?: Record<string, string>;
      } | null;
      return parseAgentAccount(account, response?.data ?? {}).role;
    })
  );

  const roles = new Set<string>();
  const failures: string[] = [];
  settled.forEach((result, index) => {
    if (result.status === "fulfilled") roles.add(result.value);
    else failures.push(`account ${index + 1} ${describe(result.reason)}`);
  });
  const missing = AgentRoleSchema.options.filter((role) => !roles.has(role));
  const resolved = `Resolved ${accounts.length - failures.length} of ${accounts.length} agent accounts`;
  const problems = failures.length > 0 ? ` (${failures.join("; ")})` : "";
  const action =
    "Check the accounts at these positions in STELLAR_AGENT_ACCOUNTS and their agent.role data. Testnet resets remove accounts; pnpm stellar:bootstrap recreates them.";

  if (missing.length > 0) {
    return {
      status: "fail",
      detail: `${resolved}${problems}. Missing roles: ${missing.join(", ")}.`,
      action,
    };
  }
  if (failures.length > 0) {
    return {
      status: "warn",
      detail: `${resolved}${problems}. All required roles are present.`,
      action,
    };
  }
  return { status: "ok", detail: `${resolved}; all required roles are present.` };
}

async function checkAxl(getJson: GetJson): Promise<Outcome> {
  const nodes = [
    ["orchestrator", AGENT_MESH.axl.orchestratorPort],
    ["research", AGENT_MESH.axl.researchPort],
    ["risk", AGENT_MESH.axl.riskPort],
    ["execution", AGENT_MESH.axl.executionPort],
  ] as const;
  const settled = await Promise.allSettled(
    nodes.map(([, port]) => getJson(`http://127.0.0.1:${port}/topology`))
  );
  const failures = settled.flatMap((result, index) =>
    result.status === "rejected"
      ? [`${nodes[index][0]} node ${describe(result.reason)}`]
      : []
  );
  if (failures.length > 0) {
    return {
      status: "fail",
      detail: `AXL: ${failures.join("; ")}.`,
      action: "Run pnpm axl:start, then pnpm axl:verify.",
    };
  }
  return { status: "ok", detail: "All four local AXL nodes are reachable." };
}

/** The Stellar SDK rejects non-HTTPS Horizon URLs, so they are not usable. */
function horizonUrl(env: NonNullable<ReadinessOptions["env"]>): string | null {
  try {
    const url = new URL(env.STELLAR_HORIZON_URL ?? DEFAULT_HORIZON_URL);
    return url.protocol === "https:" ? url.href.replace(/\/+$/, "") : null;
  } catch {
    return null;
  }
}

function invalidHorizonUrl(): Outcome {
  return {
    status: "fail",
    detail: "STELLAR_HORIZON_URL is not a valid HTTPS URL.",
    action: `Set STELLAR_HORIZON_URL to ${DEFAULT_HORIZON_URL}.`,
  };
}

function describe(error: unknown): string {
  return error instanceof ProbeError ? error.message : "is unreachable";
}

/**
 * GET JSON with a deadline that covers the body as well as the headers. The race
 * keeps the bound even if the fetch implementation is slow to honor the abort.
 */
function boundedGetJson(fetchImpl: typeof fetch, timeoutMs: number): GetJson {
  return async (url) => {
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new ProbeError(`timed out after ${timeoutMs} ms`));
        controller.abort();
      }, timeoutMs);
    });
    const request = async () => {
      const response = await fetchImpl(url, { signal: controller.signal });
      if (!response.ok) {
        await response.body?.cancel();
        throw new ProbeError(`returned HTTP ${response.status}`);
      }
      try {
        return (await response.json()) as unknown;
      } catch {
        throw new ProbeError("returned an unreadable response");
      }
    };
    try {
      return await Promise.race([request(), deadline]);
    } finally {
      clearTimeout(timer);
    }
  };
}
