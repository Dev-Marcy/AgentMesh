/**
 * Read-only deployment smoke CLI (#71). See lib/deployment/smoke.ts.
 *
 *   pnpm smoke:deployment --base-url https://<web-origin> \
 *     [--backend-url https://<express-origin>] [--task-id <existing-id>]
 */
import {
  SMOKE_USAGE,
  formatSmokeReport,
  parseSmokeArgs,
  runDeploymentSmoke,
  smokeExitCode,
} from "@/lib/deployment/smoke";

async function main(): Promise<number> {
  let args;
  try {
    args = parseSmokeArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error(SMOKE_USAGE);
    return 2;
  }
  if (args.help) {
    console.log(SMOKE_USAGE);
    return 0;
  }
  const report = await runDeploymentSmoke(args);
  console.log(args.json ? JSON.stringify(report, null, 2) : formatSmokeReport(report));
  return smokeExitCode(report);
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  });
