/**
 * Server-side operator pause for new Testnet settlements.
 *
 * The pause never stops discovery, research, risk scoring, event history, or
 * receipt lookups. It only blocks a new payment from being admitted to the
 * settlement boundary.
 *
 * Configuration is read in this order:
 *
 *   1. `AGENTMESH_SETTLEMENT_PAUSE_FILE` when set, otherwise
 *      `.agentmesh/settlement-pause.json`. The file is re-read on every
 *      settlement check, so an operator can pause or resume without a restart.
 *      Expected shape: `{ "paused": true, "reason": "optional text" }`.
 *   2. `AGENTMESH_SETTLEMENT_PAUSED`. Environment variables are fixed for the
 *      lifetime of the process, so changing it takes effect on restart.
 *
 * Accepted environment values are `true/1/yes/on` and `false/0/no/off`.
 * Unset or empty means not paused. Any other value, and any malformed pause
 * file, fails closed (paused) so a configuration mistake cannot enable
 * settlements.
 */
import fs from "node:fs";
import path from "node:path";
import type { ExecutionResult } from "@/lib/types";

export const SETTLEMENT_PAUSE_ENV = "AGENTMESH_SETTLEMENT_PAUSED";
export const SETTLEMENT_PAUSE_FILE_ENV = "AGENTMESH_SETTLEMENT_PAUSE_FILE";
export const SETTLEMENT_PAUSE_FILE = path.join(
  process.cwd(),
  ".agentmesh",
  "settlement-pause.json"
);

const TRUTHY = new Set(["true", "1", "yes", "on"]);
const FALSY = new Set(["false", "0", "no", "off"]);

export type SettlementPauseSource = "environment" | "file" | "default";

export type SettlementPauseState = {
  paused: boolean;
  reason: string;
  source: SettlementPauseSource;
  checkedAt: string;
};

export class SettlementPausedError extends Error {
  readonly state: SettlementPauseState;

  constructor(state: SettlementPauseState) {
    super(`New settlements are paused: ${state.reason}`);
    this.name = "SettlementPausedError";
    this.state = state;
  }
}

function checkedNow(): string {
  return new Date().toISOString();
}

function invalidFileState(reason: string): SettlementPauseState {
  return { paused: true, reason, source: "file", checkedAt: checkedNow() };
}

function fromEnvironment(): SettlementPauseState {
  const raw = process.env[SETTLEMENT_PAUSE_ENV];
  if (raw === undefined || raw.trim() === "") {
    return {
      paused: false,
      reason: "No settlement pause configured",
      source: "default",
      checkedAt: checkedNow(),
    };
  }

  const value = raw.trim().toLowerCase();
  if (TRUTHY.has(value)) {
    return {
      paused: true,
      reason: `${SETTLEMENT_PAUSE_ENV}=${value}`,
      source: "environment",
      checkedAt: checkedNow(),
    };
  }
  if (FALSY.has(value)) {
    return {
      paused: false,
      reason: `${SETTLEMENT_PAUSE_ENV}=${value}`,
      source: "environment",
      checkedAt: checkedNow(),
    };
  }
  return {
    paused: true,
    reason: `Invalid ${SETTLEMENT_PAUSE_ENV} value; failing closed`,
    source: "environment",
    checkedAt: checkedNow(),
  };
}

export function settlementPauseFile(): string {
  return process.env[SETTLEMENT_PAUSE_FILE_ENV]?.trim() || SETTLEMENT_PAUSE_FILE;
}

export function readSettlementPause(): SettlementPauseState {
  const file = settlementPauseFile();
  let raw: string;

  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return fromEnvironment();
    return invalidFileState(
      "Cannot read pause configuration. Settlement disabled."
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return invalidFileState(
      `Settlement pause file is not valid JSON; failing closed`
    );
  }

  if (
    typeof parsed !== "object" ||
    parsed === null ||
    typeof (parsed as { paused?: unknown }).paused !== "boolean"
  ) {
    return invalidFileState(
      `Settlement pause file must contain a boolean "paused" field; failing closed`
    );
  }

  const entry = parsed as { paused: boolean; reason?: unknown };
  return {
    paused: entry.paused,
    reason: entry.paused ? "Paused by operator" : "Not paused",
    source: "file",
    checkedAt: checkedNow(),
  };
}

export function assertSettlementAllowed(
  state: SettlementPauseState = readSettlementPause()
): void {
  if (state.paused) throw new SettlementPausedError(state);
}

export function requiresSettlement(category: string): boolean {
  return category === "execution-request";
}

export type SettlementAdmission =
  | { allowed: true }
  | { allowed: false; kind: "read-only" }
  | { allowed: false; kind: "paused"; state: SettlementPauseState };

/**
 * Shared admission decision for the settlement boundary. Callers emit a
 * completion event for read-only work and an `execution.paused` event for a
 * paused settlement; `allowed` means the caller may continue to execution.
 */
export function admitSettlement(
  category: string,
  state: SettlementPauseState = readSettlementPause()
): SettlementAdmission {
  if (!requiresSettlement(category)) return { allowed: false, kind: "read-only" };
  if (state.paused) return { allowed: false, kind: "paused", state };
  return { allowed: true };
}

export function pausedExecutionResult(
  taskId: string,
  state: SettlementPauseState
): ExecutionResult {
  return {
    taskId,
    operationId: "settlement-paused",
    status: "queued",
    chain: "stellar-testnet",
    startedAt: state.checkedAt,
    logs: [`Settlement pause (${state.source}): ${state.reason}`],
    blockedReason: state.reason,
  };
}
