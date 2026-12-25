/** Registry discovery results. Imported by client components: keep it SDK-free. */
import type { Agent } from "@/lib/types";

export type DiscoveryFailure =
  | "invalid_account"
  | "not_found"
  | "timeout"
  | "unavailable";

export type AccountOutcome = {
  /** 1-based position in STELLAR_AGENT_ACCOUNTS. */
  position: number;
  /** Null for a malformed entry, whose value is withheld: it could be a seed. */
  stellarAccount: string | null;
} & ({ status: "resolved" } | { status: "failed"; reason: DiscoveryFailure });

export type FailedOutcome = Extract<AccountOutcome, { status: "failed" }>;

export type DiscoveryStatus = "demo" | "complete" | "partial" | "failed";

/** Body of GET /api/agents. `agents` predates `discovery` and keeps its shape. */
export type RegistryDiscovery = {
  agents: Agent[];
  discovery: { status: DiscoveryStatus; outcomes: AccountOutcome[] };
};

export function summarizeOutcomes(outcomes: AccountOutcome[]): DiscoveryStatus {
  const resolved = outcomes.filter((outcome) => outcome.status === "resolved").length;
  if (resolved === outcomes.length) return "complete";
  return resolved > 0 ? "partial" : "failed";
}

export function failedOutcomes(result: RegistryDiscovery): FailedOutcome[] {
  return result.discovery.outcomes.filter(
    (outcome): outcome is FailedOutcome => outcome.status === "failed"
  );
}

/** Apply a single-account retry without disturbing any other account. */
export function mergeRetry(
  current: RegistryDiscovery,
  account: string,
  retry: RegistryDiscovery
): RegistryDiscovery {
  const byAccount = (outcome: AccountOutcome) => outcome.stellarAccount === account;
  const previous = current.discovery.outcomes.find(byAccount);
  const next = retry.discovery.outcomes.find(byAccount);
  if (!next || previous?.status !== "failed") return current;

  const agent = retry.agents.find((candidate) => candidate.stellarAccount === account);
  if (next.status === "resolved" && !agent) return current;

  const outcomes = current.discovery.outcomes.map((outcome) =>
    byAccount(outcome) ? next : outcome
  );
  const known = agent ? [...current.agents, agent] : current.agents;
  return {
    agents: outcomes.flatMap(
      (outcome) =>
        known.find((candidate) => candidate.stellarAccount === outcome.stellarAccount) ?? []
    ),
    discovery: { status: summarizeOutcomes(outcomes), outcomes },
  };
}

/** Re-read one configured account through the API. */
export async function fetchRetry(
  account: string,
  fetchImpl: typeof fetch = fetch
): Promise<RegistryDiscovery> {
  const response = await fetchImpl(
    `/api/agents?account=${encodeURIComponent(account)}`,
    { cache: "no-store" }
  );
  // A failed read is a 503 that still carries the outcome, so inspect the body.
  const body = (await response.json()) as Partial<RegistryDiscovery>;
  if (!Array.isArray(body.agents) || !Array.isArray(body.discovery?.outcomes)) {
    throw new Error("Unexpected agent discovery response");
  }
  return body as RegistryDiscovery;
}
