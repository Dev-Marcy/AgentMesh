#!/usr/bin/env tsx
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { config, parse } from "dotenv";
import {
  Horizon,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import { networkConfig } from "@/lib/config/runtime";

const root = process.cwd();
const envPath = path.join(root, ".env.local");
config({ path: envPath });

// Only the network is checked: this script is what creates the other values.
const { horizonUrl, friendbotUrl } = networkConfig(process.env);
const server = new Horizon.Server(horizonUrl);

const existing = fs.existsSync(envPath)
  ? parse(fs.readFileSync(envPath, "utf8"))
  : {};

const keys = {
  orchestrator: keypairFrom(existing.STELLAR_ORCHESTRATOR_SECRET),
  research: keypairFrom(existing.STELLAR_RESEARCH_SECRET),
  risk: keypairFrom(existing.STELLAR_RISK_SECRET),
  execution: keypairFrom(existing.STELLAR_EXECUTOR_SECRET),
};

const agents = [
  {
    keypair: keys.research,
    data: {
      "agent.name": "research-alpha",
      "agent.role": "researcher",
      "agent.capabilities": "research,analysis",
      "agent.skills": "analyze_token,gather_context",
      "agent.description": "Stellar market research and context agent",
      "agent.price": "0.25",
      "agent.model": "claude-opus-4-7",
      "axl.peer_id": "d4ce9a1cd9a30c2d0c8c826e5f5921b3f17ea06adf3f9972a52f4d0bf622ce3d",
    },
  },
  {
    keypair: keys.risk,
    data: {
      "agent.name": "risk-sentinel",
      "agent.role": "evaluator",
      "agent.capabilities": "risk,analysis",
      "agent.skills": "score_risk,decide_go_no_go",
      "agent.description": "Policy and risk scoring agent",
      "agent.price": "0.40",
      "agent.model": "claude-opus-4-7",
      "axl.peer_id": "e68bc383aca31dceb8da5554426c7073595258e37db032b85ed07b4edc4b35af",
    },
  },
  {
    keypair: keys.execution,
    data: {
      "agent.name": "execution-node",
      "agent.role": "executor",
      "agent.capabilities": "execution,monitoring",
      "agent.skills": "execute_intent",
      "agent.description": "Authorized Stellar Testnet settlement agent",
      "agent.price": "0.10",
      "agent.model": "claude-opus-4-7",
      "axl.peer_id": "6c209cf219c2b7e3783c6a82acccc245cb95aa573b122ebc79cf23fd0bbc15a2",
    },
  },
];

async function main(): Promise<void> {
  for (const keypair of Object.values(keys)) {
    await fundIfMissing(keypair.publicKey());
  }

  for (const agent of agents) {
    await seedAgent(agent.keypair, {
      ...agent.data,
      "agent.attestation": createHash("sha256")
        .update(agent.keypair.publicKey())
        .digest("hex"),
    });
  }

  const generated = {
  ...existing,
  STELLAR_HORIZON_URL: horizonUrl,
  STELLAR_FRIENDBOT_URL: friendbotUrl,
  STELLAR_ORCHESTRATOR_SECRET: keys.orchestrator.secret(),
  STELLAR_ORCHESTRATOR_ACCOUNT: keys.orchestrator.publicKey(),
  STELLAR_RESEARCH_SECRET: keys.research.secret(),
  STELLAR_RISK_SECRET: keys.risk.secret(),
  STELLAR_EXECUTOR_SECRET: keys.execution.secret(),
  STELLAR_AGENT_ACCOUNTS: agents.map(({ keypair }) => keypair.publicKey()).join(","),
  STELLAR_EXECUTION_DESTINATION: keys.orchestrator.publicKey(),
  STELLAR_EXECUTION_AMOUNT_XLM: existing.STELLAR_EXECUTION_AMOUNT_XLM ?? "0.0000001",
  };

  fs.writeFileSync(
    envPath,
    `${Object.entries(generated)
      .map(([key, value]) => `${key}=${value}`)
      .join("\n")}\n`,
    { mode: 0o600 }
  );

  console.log("Stellar Testnet bootstrap complete.");
  console.log(`Orchestrator: ${keys.orchestrator.publicKey()}`);
  for (const agent of agents) {
    console.log(`${agent.data["agent.name"]}: ${agent.keypair.publicKey()}`);
  }
  console.log("Secrets were written only to ignored .env.local (mode 0600).");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});

function keypairFrom(secret?: string): Keypair {
  return secret ? Keypair.fromSecret(secret) : Keypair.random();
}

async function fundIfMissing(publicKey: string): Promise<void> {
  try {
    await server.loadAccount(publicKey);
    return;
  } catch {
    const response = await fetch(
      `${friendbotUrl}?addr=${encodeURIComponent(publicKey)}`
    );
    if (!response.ok) {
      throw new Error(`Friendbot funding failed for ${publicKey}: ${response.status}`);
    }
  }
}

async function seedAgent(
  keypair: Keypair,
  data: Record<string, string>
): Promise<void> {
  const account = await server.loadAccount(keypair.publicKey());
  const fee = await server.fetchBaseFee();
  let builder = new TransactionBuilder(account, {
    fee: String(fee),
    networkPassphrase: Networks.TESTNET,
  });

  for (const [name, value] of Object.entries(data)) {
    builder = builder.addOperation(Operation.manageData({ name, value }));
  }

  const transaction = builder.setTimeout(60).build();
  transaction.sign(keypair);
  await server.submitTransaction(transaction);
}
