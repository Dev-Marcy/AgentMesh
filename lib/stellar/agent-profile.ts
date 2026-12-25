import type { Agent, AgentCapability, AgentRole } from "@/lib/types";

/** Decode an agent profile from Horizon's base64 account data entries. */
export function parseAgentAccount(
  stellarAccount: string,
  encoded: Record<string, string>
): Agent {
  const data = Object.fromEntries(
    Object.entries(encoded).map(([key, value]) => [
      key,
      Buffer.from(value, "base64").toString("utf8"),
    ])
  );
  const role = parseRole(data["agent.role"] ?? "researcher");

  return {
    name: data["agent.name"] ?? shortAccount(stellarAccount),
    stellarAccount,
    description: data["agent.description"] ?? "Stellar Testnet agent",
    role,
    capabilities: parseCapabilities(data["agent.capabilities"] ?? ""),
    skills: parseList(data["agent.skills"] ?? ""),
    axlPeerId: data["axl.peer_id"] ?? "",
    axlEndpoint: `http://localhost:${portForRole(role)}`,
    pricePerTaskUsdc: Number.parseFloat(data["agent.price"] ?? "0") || 0,
    model: data["agent.model"] ?? "claude-opus-4-7",
    attestation: data["agent.attestation"] || undefined,
    online: true,
  };
}

function parseCapabilities(raw: string): AgentCapability[] {
  const valid: AgentCapability[] = [
    "research",
    "analysis",
    "risk",
    "execution",
    "monitoring",
  ];
  return raw
    .split(",")
    .map((item) => item.trim() as AgentCapability)
    .filter((item) => valid.includes(item));
}

function parseList(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.map(String);
  } catch {
    // Fall back to comma-separated values.
  }
  return raw.split(",").map((item) => item.trim()).filter(Boolean);
}

function parseRole(raw: string): AgentRole {
  const roles: AgentRole[] = ["researcher", "evaluator", "executor"];
  const role = raw.trim().toLowerCase() as AgentRole;
  return roles.includes(role) ? role : "researcher";
}

function portForRole(role: AgentRole): number {
  return { researcher: 9003, evaluator: 9004, executor: 9005 }[role];
}

function shortAccount(account: string): string {
  return `${account.slice(0, 6)}…${account.slice(-6)}`;
}
