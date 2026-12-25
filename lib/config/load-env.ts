/**
 * Import this first in a process entry point. `.env.local` wins over `.env`,
 * and neither overrides a variable that is already set.
 */
import { config } from "dotenv";
import { configProblems, type Mode } from "./runtime";

config({ path: ".env.local" });
config();

/** Stop at startup, naming the fields, instead of failing midway through a task. */
export function exitOnBadConfig(label: string, modes: Mode[]): void {
  const problems = configProblems(modes, process.env);
  if (problems.length === 0) return;
  console.error(`[${label}] Invalid configuration:`);
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
