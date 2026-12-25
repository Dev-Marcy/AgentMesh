/**
 * Runtime configuration, parsed one mode at a time.
 *
 * Every function reads only the object it is given, so importing this file needs
 * no credentials. Errors name the field and the rule, never the value.
 */
import { StrKey } from "@stellar/stellar-sdk";

export type Env = Readonly<Record<string, string | undefined>>;

export type Mode = "discovery" | "model" | "execution" | "endpoints";

export class ConfigError extends Error {
  constructor(readonly problems: string[]) {
    super(`Invalid configuration: ${problems.join("; ")}`);
    this.name = "ConfigError";
  }
}

const TESTNET_NAMES = ["testnet", "stellar-testnet"];
const MAINNET_HOSTS = ["horizon.stellar.org"];

export type NetworkConfig = { horizonUrl: string; friendbotUrl: string };
export type DiscoveryConfig = NetworkConfig & { accounts: string[] };
export type ModelConfig = { provider: "groq" | "anthropic"; apiKey: string };
export type ExecutionConfig = { horizonUrl: string; secret: string; destination: string; amountXlm: string };
export type EndpointConfig = { backendUrl: string; appUrl: string; port: number };

/** Trimmed value, with a blank one treated as unset. */
function read(env: Env, name: string): string | undefined {
  return env[name]?.trim() || undefined;
}

function url(env: Env, name: string, fallback: string, protocols: string[], problems: string[]): string {
  const value = read(env, name) ?? fallback;
  try {
    if (protocols.includes(new URL(value).protocol)) return value.replace(/\/+$/, "");
  } catch {
    // Reported below.
  }
  problems.push(`${name} must be a ${protocols.map((p) => `${p}//`).join(" or ")} URL`);
  return fallback;
}

function done<T>(value: T, problems: string[]): T {
  if (problems.length) throw new ConfigError(problems);
  return value;
}

function network(env: Env, problems: string[]): NetworkConfig {
  const name = read(env, "STELLAR_NETWORK");
  if (name && !TESTNET_NAMES.includes(name.toLowerCase())) {
    problems.push("STELLAR_NETWORK is not supported; only testnet is");
  }
  // The Stellar SDK refuses plain http, so say so before the first request does.
  const horizonUrl = url(env, "STELLAR_HORIZON_URL", "https://horizon-testnet.stellar.org", ["https:"], problems);
  if (MAINNET_HOSTS.includes(new URL(horizonUrl).hostname)) {
    problems.push("STELLAR_HORIZON_URL points at Mainnet; only Testnet is supported");
  }
  const friendbotUrl = url(env, "STELLAR_FRIENDBOT_URL", "https://friendbot.stellar.org", ["https:"], problems);
  return { horizonUrl, friendbotUrl };
}

export function networkConfig(env: Env): NetworkConfig {
  const problems: string[] = [];
  return done(network(env, problems), problems);
}

/** No accounts is valid: discovery then serves the local demo agents. */
export function discoveryConfig(env: Env): DiscoveryConfig {
  const problems: string[] = [];
  const { horizonUrl, friendbotUrl } = network(env, problems);
  const accounts = (read(env, "STELLAR_AGENT_ACCOUNTS") ?? "")
    .split(",")
    .map((account) => account.trim())
    .filter(Boolean);
  accounts.forEach((account, index) => {
    if (!StrKey.isValidEd25519PublicKey(account)) {
      problems.push(`STELLAR_AGENT_ACCOUNTS entry ${index + 1} is not a G... account`);
    }
  });
  if (new Set(accounts).size !== accounts.length) {
    problems.push("STELLAR_AGENT_ACCOUNTS lists an account twice");
  }
  return done({ horizonUrl, friendbotUrl, accounts }, problems);
}

/** Groq wins when both keys are set. */
export function modelConfig(env: Env): ModelConfig {
  const groq = read(env, "GROQ_API_KEY");
  if (groq) return { provider: "groq", apiKey: groq };
  const anthropic = read(env, "ANTHROPIC_API_KEY");
  if (anthropic) return { provider: "anthropic", apiKey: anthropic };
  throw new ConfigError(["GROQ_API_KEY or ANTHROPIC_API_KEY is required"]);
}

export function executionConfig(env: Env): ExecutionConfig {
  const problems: string[] = [];
  const { horizonUrl } = network(env, problems);

  const secret = read(env, "STELLAR_EXECUTOR_SECRET") ?? "";
  if (!secret) problems.push("STELLAR_EXECUTOR_SECRET is required");
  else if (!StrKey.isValidEd25519SecretSeed(secret)) problems.push("STELLAR_EXECUTOR_SECRET is not an S... secret seed");

  const destination = read(env, "STELLAR_EXECUTION_DESTINATION") ?? "";
  if (!destination) problems.push("STELLAR_EXECUTION_DESTINATION is required");
  else if (!StrKey.isValidEd25519PublicKey(destination)) problems.push("STELLAR_EXECUTION_DESTINATION is not a G... account");

  const amountXlm = read(env, "STELLAR_EXECUTION_AMOUNT_XLM") ?? "0.0000001";
  if (!/^\d+(\.\d{1,7})?$/.test(amountXlm) || Number(amountXlm) <= 0) {
    problems.push("STELLAR_EXECUTION_AMOUNT_XLM must be a positive amount with at most 7 decimals");
  }

  return done({ horizonUrl, secret, destination, amountXlm }, problems);
}

export function endpointConfig(env: Env): EndpointConfig {
  const problems: string[] = [];
  const backendUrl = url(env, "BACKEND_URL", "http://localhost:4000", ["http:", "https:"], problems);
  const appUrl = url(env, "NEXT_PUBLIC_APP_URL", "http://localhost:3000", ["http:", "https:"], problems);
  const rawPort = read(env, "PORT") ?? "4000";
  const port = Number(rawPort);
  if (!/^\d+$/.test(rawPort) || port < 1 || port > 65535) problems.push("PORT must be a number from 1 to 65535");
  return done({ backendUrl, appUrl, port }, problems);
}

const PARSERS: Record<Mode, (env: Env) => unknown> = {
  discovery: discoveryConfig,
  model: modelConfig,
  execution: executionConfig,
  endpoints: endpointConfig,
};

/** Every problem across the given modes, each listed once. */
export function configProblems(modes: Mode[], env: Env): string[] {
  const problems = modes.flatMap((mode) => {
    try {
      PARSERS[mode](env);
      return [];
    } catch (error) {
      if (error instanceof ConfigError) return error.problems;
      throw error;
    }
  });
  return [...new Set(problems)];
}
