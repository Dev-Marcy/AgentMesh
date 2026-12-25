#!/usr/bin/env tsx
import { parseArgs } from "node:util";
import { config } from "dotenv";
import { checkReadiness, type AxlMode } from "@/lib/readiness";

config({ path: ".env.local" });
config();

const USAGE = `Usage: pnpm stack:doctor [--axl | --require-axl]

  --axl          Also check the local AXL mesh; downtime does not block
  --require-axl  Also check the local AXL mesh; downtime blocks

Exit codes: 0 ready, 1 blocking failure, 2 invalid usage`;

const LABELS = { ok: "OK  ", warn: "WARN", fail: "FAIL" } as const;

async function main(): Promise<void> {
  let axl: AxlMode = "off";
  try {
    const { values } = parseArgs({
      options: {
        axl: { type: "boolean" },
        "require-axl": { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    });
    if (values.help) {
      console.log(USAGE);
      return;
    }
    if (values.axl) axl = "optional";
    if (values["require-axl"]) axl = "required";
  } catch {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }

  const report = await checkReadiness({ axl });
  for (const check of report.checks) {
    const kind = check.required ? "required" : "optional";
    console.log(`${LABELS[check.status]} ${check.name} (${kind}, ${check.durationMs} ms)`);
    console.log(`     ${check.detail}`);
    if (check.action) console.log(`     Action: ${check.action}`);
  }
  console.log(report.ready ? "\nReady." : "\nNot ready: fix the required checks marked FAIL.");
  if (!report.ready) process.exitCode = 1;
}

main().catch(() => {
  console.error("Diagnostics failed unexpectedly.");
  process.exitCode = 1;
});
