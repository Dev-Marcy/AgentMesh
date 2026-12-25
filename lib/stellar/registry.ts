import { Horizon, NotFoundError, StrKey } from "@stellar/stellar-sdk";
import { MOCK_AGENTS } from "@/lib/mock/seed";
import { configuredAgentAccounts, STELLAR_TESTNET } from "./config";
import { parseAgentAccount } from "./agent-profile";
import type { Agent } from "@/lib/types";
import {
  summarizeOutcomes,
  type AccountOutcome,
  type DiscoveryFailure,
  type RegistryDiscovery,
} from "./discovery";

const ACCOUNT_TIMEOUT_MS = 5_000;

type DiscoveryOptions = {
  accounts?: string[];
  /** Read only this account. Null is returned if it is not configured. */
  only?: string;
  load?: (stellarAccount: string) => Promise<Agent>;
  timeoutMs?: number;
};

class LookupTimeoutError extends Error {}

/** Agents used by the pipeline. Throws when no configured account resolves. */
export async function discoverAgents(): Promise<Agent[]> {
  const { agents } = await discoverRegistry();
  if (agents.length === 0) {
    throw new Error("No configured Stellar testnet agent account could be resolved");
  }
  return agents;
}

/** Discover agents and report what happened to every configured account. */
export async function discoverRegistry(
  options?: DiscoveryOptions & { only?: undefined }
): Promise<RegistryDiscovery>;
export async function discoverRegistry(
  options: DiscoveryOptions
): Promise<RegistryDiscovery | null>;
export async function discoverRegistry({
  accounts = configuredAgentAccounts(),
  only,
  load = loadAgent,
  timeoutMs = ACCOUNT_TIMEOUT_MS,
}: DiscoveryOptions = {}): Promise<RegistryDiscovery | null> {
  if (accounts.length === 0 && only === undefined) {
    console.warn("[Stellar] STELLAR_AGENT_ACCOUNTS is not set — using testnet demo agents.");
    return { agents: MOCK_AGENTS, discovery: { status: "demo", outcomes: [] } };
  }

  const entries = accounts
    .map((account, index) => ({ account, position: index + 1 }))
    .filter(({ account }, index) => accounts.indexOf(account) === index)
    .filter(({ account }) => only === undefined || account === only);
  if (entries.length === 0) return null;

  const agents: Agent[] = [];
  const outcomes: AccountOutcome[] = [];
  const results = await Promise.all(
    entries.map(({ account }) => lookup(account, load, timeoutMs))
  );
  results.forEach((result, index) => {
    const { account, position } = entries[index];
    if (typeof result !== "string") {
      agents.push(result);
      outcomes.push({ position, stellarAccount: account, status: "resolved" });
      return;
    }
    outcomes.push({
      position,
      stellarAccount: result === "invalid_account" ? null : account,
      status: "failed",
      reason: result,
    });
  });

  return { agents, discovery: { status: summarizeOutcomes(outcomes), outcomes } };
}

async function lookup(
  account: string,
  load: (stellarAccount: string) => Promise<Agent>,
  timeoutMs: number
): Promise<Agent | DiscoveryFailure> {
  if (!StrKey.isValidEd25519PublicKey(account)) {
    // Do not log the value: a misplaced secret seed would end up in the logs.
    console.error("[Stellar] STELLAR_AGENT_ACCOUNTS contains an invalid public key");
    return "invalid_account";
  }

  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new LookupTimeoutError(`No response within ${timeoutMs} ms`)),
      timeoutMs
    );
  });
  try {
    return await Promise.race([load(account), deadline]);
  } catch (error) {
    console.error(`[Stellar] Agent account ${account} load failed`);
    if (error instanceof LookupTimeoutError) return "timeout";
    if (error instanceof NotFoundError) return "not_found";
    return "unavailable";
  } finally {
    clearTimeout(timer);
  }
}

async function loadAgent(stellarAccount: string): Promise<Agent> {
  const server = new Horizon.Server(STELLAR_TESTNET.horizonUrl);
  const account = await server.loadAccount(stellarAccount);
  return parseAgentAccount(stellarAccount, account.data_attr);
}

export async function peerIdToAgentName(peerId: string): Promise<string | undefined> {
  const agents = await discoverAgents();
  return agents.find((agent) => agent.axlPeerId === peerId)?.name;
}

export async function resolveAgent(stellarAccount: string): Promise<Agent> {
  const agents = await discoverAgents();
  return (
    agents.find((agent) => agent.stellarAccount === stellarAccount) ??
    MOCK_AGENTS[0]
  );
}
