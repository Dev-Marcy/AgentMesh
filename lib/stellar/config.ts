import "@/lib/config/load-env";
import { networkConfig } from "@/lib/config/runtime";

export const STELLAR_TESTNET = {
  network: "stellar-testnet",
  get horizonUrl() {
    return networkConfig(process.env).horizonUrl;
  },
  get friendbotUrl() {
    return networkConfig(process.env).friendbotUrl;
  },
  explorerUrl: "https://stellar.expert/explorer/testnet",
} as const;

export function configuredAgentAccounts(): string[] {
  return (process.env.STELLAR_AGENT_ACCOUNTS ?? "")
    .split(",")
    .map((account) => account.trim())
    .filter(Boolean);
}

/**
 * Public executor G-address used by the read-only audit browser. The secret is
 * never read here; when it is unset, the browser reports a configuration state.
 */
export function configuredExecutorAccount(): string | null {
  const account = process.env.STELLAR_EXECUTOR_ACCOUNT?.trim();
  return account || null;
}
