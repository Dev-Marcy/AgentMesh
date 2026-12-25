import { NotFoundError } from "@stellar/stellar-sdk";

export const DEFAULT_HORIZON_TIMEOUT_MS = 8_000;

export function stringField(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === "string" ? value : null;
}

export function numberField(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  if (typeof value === "number") return value;
  if (typeof value === "string") return Number(value) || 0;
  return 0;
}

/**
 * Horizon transaction records expose the ledger as a `ledger()` method and keep
 * the raw sequence in `ledger_attr`, so read the attribute first.
 */
export function ledgerField(record: Record<string, unknown>): number {
  return numberField(record, "ledger_attr") || numberField(record, "ledger");
}

export function isHorizonNotFound(error: unknown): boolean {
  if (error instanceof NotFoundError) return true;
  const status = (error as { response?: { status?: number } } | null)?.response?.status;
  return status === 404;
}

export async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Horizon request timed out after ${ms}ms`)), ms);
  });

  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
