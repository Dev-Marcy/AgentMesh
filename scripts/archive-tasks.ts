/**
 * Safe archival command for completed tasks (issue #65).
 * Dry-run by default: lists eligible terminal tasks and changes nothing.
 * `--apply` prunes verbose event payloads, retaining the audit receipt.
 * Repeated runs are safe (already-archived records are skipped), and a
 * task that changed state since the scan is re-checked before writing,
 * so interrupted cleanup is recovered by simply running the command again.
 * Retention window: TASK_RETENTION_DAYS (default 30).
 */
import fs from "fs";
import path from "path";
import {
  archiveRecord,
  findEligible,
  isEligibleForArchival,
  retentionCutoff,
  DEFAULT_RETENTION_DAYS,
  type ArchivableRecord,
} from "../lib/store/retention";

const DB_PATH = process.env.VERCEL
  ? "/tmp/.tasks.json"
  : path.join(process.cwd(), ".tasks.json");
const apply = process.argv.includes("--apply");
const retentionDays = Number(process.env.TASK_RETENTION_DAYS ?? DEFAULT_RETENTION_DAYS);

// Offline maintenance only. Never replace the store after a read or parse failure.
const snapshot = fs.readFileSync(DB_PATH, "utf8");
const db: Record<string, ArchivableRecord> = JSON.parse(snapshot);
if (!db || typeof db !== "object" || Array.isArray(db)) throw new Error("Invalid task store");

const now = new Date();
const eligible = findEligible(db, now, retentionDays);
console.log(
  `${apply ? "Archiving" : "Dry run:"} ${eligible.length} eligible task(s) ` +
    `(terminal, updated at/before ${retentionCutoff(now, retentionDays).toISOString()})`
);
for (const id of eligible) console.log(`  ${id}`);

if (apply && eligible.length > 0) {
  // Re-read and re-check each record so a task that became active again
  // during cleanup is skipped, then write atomically.
  const cutoff = retentionCutoff(now, retentionDays);
  let archived = 0;
  for (const id of eligible) {
    const record = db[id];
    if (record && isEligibleForArchival(record, cutoff)) {
      db[id] = archiveRecord(record, now.toISOString());
      archived++;
    }
  }
  const tmp = `${DB_PATH}.${process.pid}.tmp`;
  if (fs.readFileSync(DB_PATH, "utf8") !== snapshot) throw new Error("Task store changed. Stop the server before archiving.");
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), { flag: "wx", mode: 0o600 });
  fs.renameSync(tmp, DB_PATH);
  console.log(`Archived ${archived} task(s). Re-running is safe.`);
}
