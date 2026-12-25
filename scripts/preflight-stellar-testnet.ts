#!/usr/bin/env tsx
import { parseArgs } from "node:util";
import { Keypair } from "@stellar/stellar-sdk";
import { STELLAR_TESTNET } from "../lib/stellar/config";
import {
  createHorizonServer,
  formatXlm,
  preflightSettlement,
  type PreflightReport,
} from "../lib/stellar/preflight";

const USAGE = `Usage: pnpm stellar:preflight [options]

Read-only settlement estimate for Stellar Testnet. Nothing is signed or sent.

  --source <G...>       Executor account (default: from STELLAR_EXECUTOR_SECRET)
  --destination <G...>  Recipient (default: STELLAR_EXECUTION_DESTINATION)
  --amount <XLM>        Payment (default: STELLAR_EXECUTION_AMOUNT_XLM)
  --task-id <id>        Detect audit entries that already exist for this task
  --json                Print the report as JSON, with amounts in stroops
  --help                Show this message`;

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      source: { type: "string" },
      destination: { type: "string" },
      amount: { type: "string" },
      "task-id": { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return;
  }

  const { report } = await preflightSettlement(
    createHorizonServer(STELLAR_TESTNET.horizonUrl),
    {
      source: values.source ?? configuredExecutor(),
      destination:
        values.destination ?? process.env.STELLAR_EXECUTION_DESTINATION ?? "",
      amountXlm:
        values.amount ?? process.env.STELLAR_EXECUTION_AMOUNT_XLM ?? "0.0000001",
      taskId: values["task-id"],
    }
  );

  if (report.failures.some(({ code }) => code === "invalid_source" || code === "invalid_destination")) {
    throw new Error("Source and destination must be public G-addresses.");
  }

  if (values.json) {
    console.log(
      JSON.stringify(
        report,
        (_key, value) => (typeof value === "bigint" ? String(value) : value),
        2
      )
    );
  } else {
    printReport(report);
  }
  if (!report.ok) process.exitCode = 1;
}

function configuredExecutor(): string {
  const secret = process.env.STELLAR_EXECUTOR_SECRET;
  if (!secret) {
    throw new Error("Set STELLAR_EXECUTOR_SECRET or pass --source <G...>");
  }
  try {
    return Keypair.fromSecret(secret).publicKey();
  } catch {
    throw new Error("STELLAR_EXECUTOR_SECRET is not a valid S... seed");
  }
}

function printReport({ request, estimate, failures, ok }: PreflightReport): void {
  console.log("Stellar Testnet settlement preflight (read-only)");
  console.log(`Source:      ${request.source}`);
  console.log(`Destination: ${request.destination}`);
  if (estimate) {
    const rows: [string, bigint][] = [
      ["Balance", estimate.balance],
      ["Selling liabilities", -estimate.sellingLiabilities],
      ["Current reserve", -estimate.currentReserve],
      ["Available", estimate.available],
      ["Payment", -estimate.payment],
      [`Reserve, ${estimate.newDataEntries} new entries`, -estimate.newEntryReserve],
      ["Maximum fee", -estimate.fee],
      ["Remaining", estimate.remaining],
    ];
    for (const [label, stroops] of rows) {
      console.log(`${label.padEnd(24)}${formatXlm(stroops).padStart(22)} XLM`);
    }
  }
  for (const failure of failures) {
    console.error(`FAIL [${failure.code}] ${failure.message}`);
  }
  if (ok) console.log("OK: the executor can cover the complete transaction.");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
