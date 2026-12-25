import {
  Horizon,
  Networks,
  NotFoundError,
  StrKey,
} from "@stellar/stellar-sdk";
import { auditEntryNames } from "./audit";

const STROOPS_PER_XLM = BigInt(10_000_000);
const MAX_STROOPS = BigInt("9223372036854775807");
const ZERO = BigInt(0);
const DATA_ENTRY_COUNT = 3;
/** One native payment plus the audit data entries. */
const OPERATION_COUNT = 1 + DATA_ENTRY_COUNT;
/** Protocol limit on the subentries a single account can own. */
const MAX_SUBENTRIES = 1000;
const HORIZON_TIMEOUT_MS = 15_000;

export type PreflightFailureCode =
  | "invalid_source"
  | "invalid_destination"
  | "invalid_amount"
  | "horizon_unavailable"
  | "wrong_network"
  | "source_not_found"
  | "destination_not_found"
  | "subentry_limit"
  | "insufficient_funds";

export type PreflightFailure = { code: PreflightFailureCode; message: string };

export type PreflightRequest = {
  source: string;
  destination: string;
  amountXlm: string;
  /** Omit to assume that all three audit entries are new. */
  taskId?: string;
};

/** All monetary values are in stroops. */
export type PreflightEstimate = {
  balance: bigint;
  sellingLiabilities: bigint;
  baseReserve: bigint;
  /** Reserve already locked, after sponsorship adjustments. */
  currentReserve: bigint;
  /** Balance above the reserve and liabilities. Negative if below them. */
  available: bigint;
  /** Net debit of the payment: zero when the executor pays itself. */
  payment: bigint;
  newDataEntries: number;
  newEntryReserve: bigint;
  baseFee: bigint;
  /** Maximum fee for the complete transaction. */
  fee: bigint;
  required: bigint;
  /** available - required. Negative values are the shortfall. */
  remaining: bigint;
};

export type PreflightReport = {
  ok: boolean;
  network: "stellar-testnet";
  request: PreflightRequest;
  failures: PreflightFailure[];
  /** Null when the inputs or the ledger state could not be read. */
  estimate: PreflightEstimate | null;
};

export type PreflightResult = {
  report: PreflightReport;
  /** The exact account state behind the estimate, for building the transaction. */
  sourceAccount: Horizon.AccountResponse | null;
};

export class PreflightError extends Error {
  constructor(readonly report: PreflightReport) {
    super(
      `Settlement preflight failed: ${report.failures
        .map((failure) => failure.message)
        .join("; ")}`
    );
    this.name = "PreflightError";
  }
}

/** Creates a Horizon client whose reads cannot hang indefinitely. */
export function createHorizonServer(
  url: string,
  options: { allowHttp?: boolean; timeoutMs?: number } = {}
): Horizon.Server {
  const server = new Horizon.Server(url, { allowHttp: options.allowHttp });
  server.httpClient.defaults.timeout = options.timeoutMs ?? HORIZON_TIMEOUT_MS;
  return server;
}

/** Parses a non-negative decimal XLM string without floating-point rounding. */
export function parseStroops(value: string): bigint | null {
  const match = /^(\d+)(?:\.(\d{1,7}))?$/.exec(value);
  if (!match) return null;
  const stroops =
    BigInt(match[1]) * STROOPS_PER_XLM + BigInt((match[2] ?? "").padEnd(7, "0"));
  return stroops <= MAX_STROOPS ? stroops : null;
}

export function formatXlm(stroops: bigint): string {
  const absolute = stroops < ZERO ? -stroops : stroops;
  const fraction = String(absolute % STROOPS_PER_XLM).padStart(7, "0");
  return `${stroops < ZERO ? "-" : ""}${absolute / STROOPS_PER_XLM}.${fraction}`;
}

/**
 * Read-only check of a settlement. It never needs a secret seed, and it reports
 * problems instead of throwing so that callers decide how to surface them.
 */
export async function preflightSettlement(
  server: Horizon.Server,
  request: PreflightRequest
): Promise<PreflightResult> {
  const failures: PreflightFailure[] = [];
  const fail = (code: PreflightFailureCode, message: string) =>
    failures.push({ code, message });
  const finish = (
    estimate: PreflightEstimate | null = null,
    sourceAccount: Horizon.AccountResponse | null = null
  ): PreflightResult => ({
    report: {
      ok: failures.length === 0,
      network: "stellar-testnet",
      request,
      failures,
      estimate,
    },
    sourceAccount,
  });

  if (!StrKey.isValidEd25519PublicKey(request.source)) {
    fail("invalid_source", "Executor source must be a valid G... account");
  }
  if (!StrKey.isValidEd25519PublicKey(request.destination)) {
    fail(
      "invalid_destination",
      "STELLAR_EXECUTION_DESTINATION must be a valid G... account"
    );
  }
  const amount = parseStroops(request.amountXlm);
  if (amount === null || amount === ZERO) {
    fail(
      "invalid_amount",
      "Payment amount must be a positive decimal XLM value with at most seven fractional digits"
    );
  }
  if (failures.length > 0 || amount === null) return finish();

  try {
    const [root, ledgers, feeStats, source, destination] = await Promise.all([
      server.root(),
      server.ledgers().order("desc").limit(1).call(),
      server.feeStats(),
      loadAccountOrNull(server, request.source),
      loadAccountOrNull(server, request.destination),
    ]);

    if (root.network_passphrase !== Networks.TESTNET) {
      fail("wrong_network", "Horizon does not serve Stellar Testnet");
      return finish();
    }
    if (!destination) {
      fail(
        "destination_not_found",
        `Destination ${request.destination} is not funded on Testnet`
      );
    }
    if (!source) {
      fail(
        "source_not_found",
        `Executor ${request.source} is not funded on Testnet`
      );
      return finish();
    }

    const estimate = estimateSettlement({
      source,
      baseReserve: readCount(ledgers.records[0]?.base_reserve_in_stroops),
      baseFee: readCount(feeStats.last_ledger_base_fee),
      payment: request.source === request.destination ? ZERO : amount,
      taskId: request.taskId,
    });

    if (source.subentry_count + estimate.newDataEntries > MAX_SUBENTRIES) {
      fail(
        "subentry_limit",
        `Executor has ${source.subentry_count} subentries and cannot add ${estimate.newDataEntries} more (limit ${MAX_SUBENTRIES})`
      );
    }
    if (estimate.remaining < ZERO) {
      fail(
        "insufficient_funds",
        `Executor needs ${formatXlm(estimate.required)} XLM but has ${formatXlm(estimate.available)} XLM available (short by ${formatXlm(-estimate.remaining)} XLM)`
      );
    }
    return finish(estimate, source);
  } catch (error) {
    // Never fall back to guessed fees or reserves when Horizon cannot answer.
    const reason = error instanceof Error ? error.message : "unknown error";
    fail("horizon_unavailable", `Could not read Testnet state from Horizon: ${reason}`);
    return finish();
  }
}

function estimateSettlement(input: {
  source: Horizon.AccountResponse;
  baseReserve: bigint;
  baseFee: bigint;
  payment: bigint;
  taskId?: string;
}): PreflightEstimate {
  const { source, baseReserve, baseFee, payment } = input;
  const native = source.balances.find((line) => line.asset_type === "native");
  const balance = parseStroops(native?.balance ?? "");
  const sellingLiabilities = parseStroops(
    native && "selling_liabilities" in native ? native.selling_liabilities : ""
  );
  if (balance === null || sellingLiabilities === null) {
    throw new Error("unexpected native balance in the account response");
  }

  const reserveUnits =
    BigInt(2) +
    readCount(source.subentry_count) +
    readCount(source.num_sponsoring) -
    readCount(source.num_sponsored);
  const currentReserve = reserveUnits * baseReserve;
  const available = balance - sellingLiabilities - currentReserve;

  let newDataEntries = DATA_ENTRY_COUNT;
  if (input.taskId !== undefined) {
    const { digest, risk, agents } = auditEntryNames(input.taskId);
    newDataEntries = [digest, risk, agents].filter(
      (name) => !Object.hasOwn(source.data_attr, name)
    ).length;
  }

  const newEntryReserve = BigInt(newDataEntries) * baseReserve;
  const fee = baseFee * BigInt(OPERATION_COUNT);
  const required = payment + newEntryReserve + fee;
  return {
    balance,
    sellingLiabilities,
    baseReserve,
    currentReserve,
    available,
    payment,
    newDataEntries,
    newEntryReserve,
    baseFee,
    fee,
    required,
    remaining: available - required,
  };
}

async function loadAccountOrNull(
  server: Horizon.Server,
  accountId: string
): Promise<Horizon.AccountResponse | null> {
  try {
    return await server.loadAccount(accountId);
  } catch (error) {
    if (error instanceof NotFoundError) return null;
    throw error;
  }
}

function readCount(value: unknown): bigint {
  if (!/^\d+$/.test(String(value))) {
    throw new Error("unexpected numeric field in the response");
  }
  return BigInt(String(value));
}
