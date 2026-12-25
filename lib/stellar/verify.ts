import { Horizon } from "@stellar/stellar-sdk";
import { sanitizeTaskId } from "./client";
import { STELLAR_TESTNET } from "./config";
import {
  DEFAULT_HORIZON_TIMEOUT_MS,
  isHorizonNotFound,
  ledgerField,
  stringField,
  withTimeout,
} from "./horizon";

const OPERATION_PAGE_LIMIT = 200;
const MAX_OPERATION_PAGES = 20;

export type ReceiptTransaction = {
  hash: string;
  successful: boolean;
  ledger: number;
  sourceAccount: string;
  memo: string | null;
  memoType: string | null;
  createdAt: string;
};

export type ReceiptOperation = {
  id: string;
  pagingToken: string;
  transactionHash: string;
  type: string;
  sourceAccount: string;
  assetType: string | null;
  from: string | null;
  to: string | null;
  amount: string | null;
  name: string | null;
  value: string | null;
};

export type ReceiptOperationsPage = {
  records: ReceiptOperation[];
  nextCursor: string | null;
};

/** Read-only view of Horizon. Implementations must never submit a transaction. */
export interface ReceiptSource {
  loadTransaction(hash: string): Promise<ReceiptTransaction | null>;
  fetchOperationsPage(hash: string, cursor: string | null): Promise<ReceiptOperationsPage>;
}

export type RecordedSettlement = {
  taskId: string;
  txHash: string;
  ledger?: number | null;
  auditKey?: string | null;
  sourceAccount?: string | null;
  destinationAccount?: string | null;
  amountXlm?: string | null;
  riskDecision?: "approved" | "rejected" | null;
};

export type VerificationCheckState = "pass" | "fail" | "unknown";

export type VerificationCheck = {
  id: string;
  label: string;
  state: VerificationCheckState;
  expected?: string;
  actual?: string;
  detail?: string;
};

export type VerificationStatus = "verified" | "mismatched" | "pending" | "unavailable";

export type SettlementVerification = {
  status: VerificationStatus;
  message: string;
  checkedAt: string;
  txHash: string;
  ledger: number | null;
  explorerUrl: string | null;
  checks: VerificationCheck[];
};

export function normalizeXlmAmount(amount: string): string | null {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(amount.trim());
  if (!match) return null;
  const fraction = (match[2] ?? "").replace(/0+$/, "");
  if (fraction.length > 7) return null;
  const whole = match[1].replace(/^0+(?=\d)/, "");
  return `${whole}.${fraction.padEnd(7, "0")}`;
}

export async function verifySettlement(
  record: RecordedSettlement,
  source: ReceiptSource
): Promise<SettlementVerification> {
  const checkedAt = new Date().toISOString();
  const explorerUrl = record.txHash
    ? `${STELLAR_TESTNET.explorerUrl}/tx/${record.txHash}`
    : null;
  const base = { checkedAt, txHash: record.txHash, explorerUrl };

  if (!record.txHash) {
    return {
      ...base,
      status: "pending",
      ledger: null,
      checks: [],
      message: "No settlement transaction is recorded for this task yet.",
    };
  }

  let transaction: ReceiptTransaction | null;
  try {
    transaction = await source.loadTransaction(record.txHash);
  } catch {
    return {
      ...base,
      status: "unavailable",
      ledger: null,
      checks: [],
      message:
        "Horizon is temporarily unavailable. The verifier only reads ledger data and submitted nothing; try again shortly.",
    };
  }

  if (!transaction) {
    return {
      ...base,
      status: "pending",
      ledger: null,
      checks: [],
      message:
        "Horizon has not returned this transaction yet. Verification completes once the ledger ingests it.",
    };
  }

  let operations: ReceiptOperation[];
  try {
    operations = await collectReceiptOperations(source, record.txHash);
  } catch {
    return {
      ...base,
      status: "unavailable",
      ledger: transaction.ledger,
      checks: [],
      message:
        "Horizon returned the transaction but its operations are temporarily unavailable. Try again shortly.",
    };
  }

  const checks = buildChecks(record, transaction, operations);
  const status = summarize(checks);

  return {
    ...base,
    status,
    ledger: transaction.ledger,
    checks,
    message: STATUS_MESSAGE[status],
  };
}

export async function collectReceiptOperations(
  source: ReceiptSource,
  hash: string
): Promise<ReceiptOperation[]> {
  const records: ReceiptOperation[] = [];
  let cursor: string | null = null;

  for (let page = 0; page < MAX_OPERATION_PAGES; page += 1) {
    const result = await source.fetchOperationsPage(hash, cursor);
    records.push(...result.records);
    if (!result.nextCursor) break;
    cursor = result.nextCursor;
  }

  return records;
}

const STATUS_MESSAGE: Record<VerificationStatus, string> = {
  verified: "The ledger receipt matches the recorded settlement.",
  mismatched: "The ledger receipt does not match the recorded settlement.",
  pending:
    "Verification is incomplete because the recorded settlement is missing data for one or more checks.",
  unavailable: "Horizon is temporarily unavailable. Try again shortly.",
};

function summarize(checks: VerificationCheck[]): VerificationStatus {
  if (checks.some((check) => check.state === "fail")) return "mismatched";
  if (checks.some((check) => check.state === "unknown")) return "pending";
  return "verified";
}

function buildChecks(
  record: RecordedSettlement,
  transaction: ReceiptTransaction,
  operations: ReceiptOperation[]
): VerificationCheck[] {
  const payments = operations.filter(
    (operation) =>
      operation.type === "payment" &&
      operation.assetType === "native" &&
      operation.transactionHash === record.txHash &&
      operation.sourceAccount === transaction.sourceAccount &&
      operation.from === transaction.sourceAccount
  );

  return [
    {
      id: "transaction",
      label: "Transaction found",
      state: transaction.hash === record.txHash ? "pass" : "fail",
      actual: transaction.hash,
    },
    {
      id: "success",
      label: "Transaction succeeded",
      state: transaction.successful ? "pass" : "fail",
      actual: transaction.successful ? "successful" : "failed",
      detail: transaction.successful
        ? undefined
        : "Horizon reports that this transaction failed, so it cannot settle a task.",
    },
    sourceCheck(record, transaction),
    destinationCheck(record, payments),
    amountCheck(record, payments),
    ledgerCheck(record, transaction),
    ...auditChecks(record, operations),
    memoCheck(record, transaction),
  ];
}

function sourceCheck(
  record: RecordedSettlement,
  transaction: ReceiptTransaction
): VerificationCheck {
  if (!record.sourceAccount) {
    return {
      id: "source",
      label: "Source account",
      state: "unknown",
      actual: transaction.sourceAccount,
      detail: "No executor account is recorded for this settlement.",
    };
  }
  return {
    id: "source",
    label: "Source account",
    state: transaction.sourceAccount === record.sourceAccount ? "pass" : "fail",
    expected: record.sourceAccount,
    actual: transaction.sourceAccount,
  };
}

function destinationCheck(
  record: RecordedSettlement,
  payments: ReceiptOperation[]
): VerificationCheck {
  const recipients = unique(payments.map((payment) => payment.to).filter(isString));
  const actual = recipients.length > 0 ? recipients.join(", ") : "no payment operations";

  if (!record.destinationAccount) {
    return {
      id: "destination",
      label: "Destination account",
      state: "unknown",
      actual,
      detail: "No destination account is recorded for this settlement.",
    };
  }

  const matched = recipients.includes(record.destinationAccount);
  return {
    id: "destination",
    label: "Destination account",
    state: matched ? "pass" : "fail",
    expected: record.destinationAccount,
    actual,
    detail: matched
      ? undefined
      : "The transaction contains no native payment to the recorded destination.",
  };
}

function amountCheck(
  record: RecordedSettlement,
  payments: ReceiptOperation[]
): VerificationCheck {
  if (!record.amountXlm) {
    return {
      id: "amount",
      label: "XLM amount",
      state: "unknown",
      detail: "No payment amount is recorded for this settlement.",
    };
  }

  const expected = normalizeXlmAmount(record.amountXlm);
  if (!expected) {
    return {
      id: "amount",
      label: "XLM amount",
      state: "unknown",
      expected: record.amountXlm,
      detail: "The recorded amount is not a valid XLM amount.",
    };
  }

  const candidates = record.destinationAccount
    ? payments.filter((payment) => payment.to === record.destinationAccount)
    : payments;
  const amounts = candidates
    .map((payment) => payment.amount)
    .filter(isString)
    .map((amount) => normalizeXlmAmount(amount) ?? amount);

  if (amounts.length === 0) {
    return {
      id: "amount",
      label: "XLM amount",
      state: "fail",
      expected,
      actual: "no matching payment",
      detail: "No payment operation matches the recorded destination.",
    };
  }

  const matched = amounts.includes(expected);
  return {
    id: "amount",
    label: "XLM amount",
    state: matched ? "pass" : "fail",
    expected,
    actual: unique(amounts).join(", "),
  };
}

function ledgerCheck(
  record: RecordedSettlement,
  transaction: ReceiptTransaction
): VerificationCheck {
  if (record.ledger === undefined || record.ledger === null) {
    return {
      id: "ledger",
      label: "Ledger",
      state: "unknown",
      actual: String(transaction.ledger),
      detail: "No ledger number is recorded for this settlement.",
    };
  }
  return {
    id: "ledger",
    label: "Ledger",
    state: transaction.ledger === record.ledger ? "pass" : "fail",
    expected: String(record.ledger),
    actual: String(transaction.ledger),
  };
}

const AUDIT_ENTRIES: { namespace: string; label: string }[] = [
  { namespace: "sha256", label: "Audit digest entry" },
  { namespace: "risk", label: "Risk decision entry" },
  { namespace: "agents", label: "Participant digest entry" },
];

function auditChecks(
  record: RecordedSettlement,
  operations: ReceiptOperation[]
): VerificationCheck[] {
  if (!record.auditKey) {
    return [
      {
        id: "audit",
        label: "Audit entries",
        state: "unknown",
        detail: "No audit key is recorded for this task.",
      },
    ];
  }

  return AUDIT_ENTRIES.map(({ namespace, label }) => {
    const dataName = `${record.auditKey}.${namespace}`;
    const operation = operations.find(
      (entry) => entry.type === "manage_data" && entry.name === dataName &&
        entry.sourceAccount === record.sourceAccount && entry.transactionHash === record.txHash
    );

    if (!operation) {
      return {
        id: `audit.${namespace}`,
        label,
        state: "fail" as const,
        expected: dataName,
        detail: "The audit entry is missing from the transaction.",
      };
    }
    if (operation.value === null) {
      return {
        id: `audit.${namespace}`,
        label,
        state: "fail" as const,
        expected: dataName,
        actual: "deleted",
        detail: "The audit entry was deleted in a later transaction.",
      };
    }

    const value = decodeAuditValue(operation.value);
    if (namespace === "risk" && record.riskDecision && value) {
      const matched = value.startsWith(`${record.riskDecision}:`);
      return {
        id: `audit.${namespace}`,
        label,
        state: matched ? ("pass" as const) : ("fail" as const),
        expected: `${record.riskDecision}:<score>`,
        actual: value,
        detail: matched
          ? undefined
          : "The recorded risk decision does not match the ledger entry.",
      };
    }

    return {
      id: `audit.${namespace}`,
      label,
      state: "pass" as const,
      expected: dataName,
      actual: value ?? `${operation.value.slice(0, 12)}…`,
    };
  });
}

function memoCheck(
  record: RecordedSettlement,
  transaction: ReceiptTransaction
): VerificationCheck {
  if (!record.taskId) {
    return {
      id: "memo",
      label: "Task reference memo",
      state: "unknown",
      detail: "No task identifier is recorded for this settlement.",
    };
  }

  const expected = `agentmesh:${sanitizeTaskId(record.taskId)}`;
  const actual = transaction.memo ?? "";
  const matched = transaction.memoType === "text" && actual === expected;

  return {
    id: "memo",
    label: "Task reference memo",
    state: matched ? "pass" : "fail",
    expected,
    actual: actual || "no memo",
  };
}

export function decodeAuditValue(value: string | null): string | null {
  if (value === null) return null;
  const decoded = Buffer.from(value, "base64").toString("utf8");
  if (!decoded) return null;
  return /^[\x20-\x7e]+$/.test(decoded) ? decoded : null;
}

export class HorizonReceiptSource implements ReceiptSource {
  private readonly server: Horizon.Server;
  private readonly timeoutMs: number;

  constructor(
    horizonUrl: string = STELLAR_TESTNET.horizonUrl,
    timeoutMs = DEFAULT_HORIZON_TIMEOUT_MS
  ) {
    this.server = new Horizon.Server(horizonUrl);
    this.timeoutMs = timeoutMs;
  }

  async loadTransaction(hash: string): Promise<ReceiptTransaction | null> {
    try {
      const record = await withTimeout(
        this.server.transactions().transaction(hash).call(),
        this.timeoutMs
      );
      return mapTransaction(record as unknown as Record<string, unknown>);
    } catch (error) {
      if (isHorizonNotFound(error)) return null;
      throw error;
    }
  }

  async fetchOperationsPage(
    hash: string,
    cursor: string | null
  ): Promise<ReceiptOperationsPage> {
    const builder = this.server
      .operations()
      .forTransaction(hash)
      .order("asc")
      .limit(OPERATION_PAGE_LIMIT);
    if (cursor) builder.cursor(cursor);

    const page = await withTimeout(builder.call(), this.timeoutMs);
    const records = page.records.map((record) =>
      mapOperation(record as unknown as Record<string, unknown>)
    );
    const last = records[records.length - 1];
    return {
      records,
      nextCursor:
        records.length === OPERATION_PAGE_LIMIT && last ? last.pagingToken : null,
    };
  }
}

function mapTransaction(record: Record<string, unknown>): ReceiptTransaction {
  return {
    hash: stringField(record, "hash") ?? "",
    successful: record.successful === true,
    ledger: ledgerField(record),
    sourceAccount: stringField(record, "source_account") ?? "",
    memo: stringField(record, "memo"),
    memoType: stringField(record, "memo_type"),
    createdAt: stringField(record, "created_at") ?? "",
  };
}

function mapOperation(record: Record<string, unknown>): ReceiptOperation {
  return {
    id: stringField(record, "id") ?? "",
    pagingToken: stringField(record, "paging_token") ?? "",
    transactionHash: stringField(record, "transaction_hash") ?? "",
    type: stringField(record, "type") ?? "",
    sourceAccount: stringField(record, "source_account") ?? "",
    assetType: stringField(record, "asset_type"),
    from: stringField(record, "from"),
    to: stringField(record, "to"),
    amount: stringField(record, "amount"),
    name: stringField(record, "name"),
    value: record.value === null ? null : stringField(record, "value"),
  };
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

function isString(value: string | null | undefined): value is string {
  return typeof value === "string" && value.length > 0;
}
