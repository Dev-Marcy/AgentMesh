import { Horizon } from "@stellar/stellar-sdk";
import { STELLAR_TESTNET } from "./config";
import {
  DEFAULT_HORIZON_TIMEOUT_MS,
  isHorizonNotFound,
  ledgerField,
  stringField,
  withTimeout,
} from "./horizon";

const AUDIT_NAMESPACES = ["sha256", "risk", "agents"] as const;
const AUDIT_NAME_PATTERN = /^audit\.(v1\.[a-f0-9]{32}|[a-z0-9]{1,12})\.([a-z0-9_]{1,20})$/;
const DEFAULT_PAGE_LIMIT = 50;
const MAX_PAGE_LIMIT = 200;
const MAX_OPERATION_PAGES = 5;
const TRANSACTION_BATCH_SIZE = 5;

export type AuditNamespace = (typeof AUDIT_NAMESPACES)[number];
export type AuditEntryNamespace = AuditNamespace | "unknown";

export type AuditOperation = {
  id: string;
  pagingToken: string;
  transactionHash: string;
  type: string;
  sourceAccount: string;
  createdAt: string;
  name: string | null;
  value: string | null;
};

export type AuditTransaction = {
  hash: string;
  ledger: number;
  successful: boolean;
  sourceAccount: string;
  memo: string | null;
  memoType: string | null;
  createdAt: string;
};

export type AuditOperationsPage = {
  records: AuditOperation[];
  nextCursor: string | null;
};

/** Read-only view of Horizon account operations. Implementations must never submit. */
export interface AuditHistorySource {
  fetchAccountOperationsPage(
    account: string,
    cursor: string | null,
    limit: number
  ): Promise<AuditOperationsPage>;
  loadTransactions(hashes: string[]): Promise<Map<string, AuditTransaction | null>>;
}

export type AuditHistoryEntry = {
  operationId: string;
  dataName: string;
  namespace: AuditEntryNamespace;
  valuePreview: string | null;
  deleted: boolean;
};

export type AuditHistoryGroup = {
  transactionHash: string;
  ledger: number | null;
  createdAt: string;
  sourceAccount: string;
  memo: string | null;
  taskReference: string | null;
  auditKey: string | null;
  entries: AuditHistoryEntry[];
  complete: boolean;
  issues: string[];
};

export type AuditHistoryState = "ok" | "empty" | "unavailable";

export type AuditHistoryPage = {
  state: AuditHistoryState;
  account: string;
  groups: AuditHistoryGroup[];
  nextCursor: string | null;
  message?: string;
};

export type AuditHistoryOptions = {
  cursor?: string | null;
  limit?: number;
  auditKey?: string | null;
};

export async function loadAuditHistory(
  source: AuditHistorySource,
  account: string,
  options: AuditHistoryOptions = {}
): Promise<AuditHistoryPage> {
  const limit = Math.min(
    Math.max(Math.trunc(options.limit ?? DEFAULT_PAGE_LIMIT) || DEFAULT_PAGE_LIMIT, 1),
    MAX_PAGE_LIMIT
  );
  const { records, nextCursor } = await collectAuditOperations(
    source,
    account,
    options.cursor ?? null,
    limit
  );

  const auditRecords = records.filter(isAuditOperation);
  if (auditRecords.length === 0) {
    return {
      state: "empty",
      account,
      groups: [],
      nextCursor,
      message: nextCursor
        ? "No audit entries in this range. Continue to older operations."
        : "No AgentMesh audit entries were found for this account.",
    };
  }

  const hashes = [...new Set(auditRecords.map((record) => record.transactionHash))];
  const transactions = await source.loadTransactions(hashes);
  const groups = groupAuditOperations(auditRecords, transactions);
  const filter = options.auditKey?.trim() ?? "";
  const filtered = filter ? groups.filter((group) => matchesAuditKey(group, filter)) : groups;

  if (filtered.length === 0) {
    return {
      state: "empty",
      account,
      groups: [],
      nextCursor,
      message: `No audit entries match "${filter}".`,
    };
  }

  return { state: "ok", account, groups: filtered, nextCursor };
}

/**
 * Reads operations page by page and keeps every transaction whole. A transaction
 * whose writes straddle a page boundary continues into the next page instead of
 * being split into two groups.
 */
export async function collectAuditOperations(
  source: AuditHistorySource,
  account: string,
  cursor: string | null,
  limit: number
): Promise<{ records: AuditOperation[]; nextCursor: string | null }> {
  const records: AuditOperation[] = [];
  let nextCursor: string | null = cursor;

  for (let pageIndex = 0; pageIndex < MAX_OPERATION_PAGES; pageIndex += 1) {
    const page = await source.fetchAccountOperationsPage(account, nextCursor, limit);
    records.push(...page.records);

    if (!page.nextCursor) {
      nextCursor = null;
      break;
    }

    const lastRecord = page.records[page.records.length - 1];
    if (!lastRecord) {
      nextCursor = page.nextCursor;
      break;
    }

    const probe = await source.fetchAccountOperationsPage(account, page.nextCursor, limit);
    if (probe.records.length === 0) {
      nextCursor = null;
      break;
    }

    const continuation = takeWhile(
      probe.records,
      (record) => record.transactionHash === lastRecord.transactionHash
    );
    if (continuation.length === 0) {
      nextCursor = page.nextCursor;
      break;
    }

    records.push(...continuation);
    if (continuation.length < probe.records.length) {
      // The next probe record belongs to another transaction, so this one is whole.
      nextCursor = continuation[continuation.length - 1].pagingToken;
      break;
    }

    nextCursor = probe.nextCursor;
    if (!nextCursor) break;
  }

  return { records, nextCursor };
}

export function groupAuditOperations(
  records: AuditOperation[],
  transactions: Map<string, AuditTransaction | null>
): AuditHistoryGroup[] {
  const byTransaction = new Map<string, AuditOperation[]>();

  for (const record of records) {
    if (!isAuditOperation(record)) continue;
    const existing = byTransaction.get(record.transactionHash);
    if (existing) existing.push(record);
    else byTransaction.set(record.transactionHash, [record]);
  }

  return [...byTransaction.entries()].map(([hash, operations]) =>
    buildGroup(hash, operations, transactions.get(hash) ?? null)
  );
}

export function parseAuditName(
  name: string
): { auditKey: string; namespace: AuditEntryNamespace } | null {
  const match = AUDIT_NAME_PATTERN.exec(name.trim().toLowerCase());
  if (!match) return null;
  const namespace = (AUDIT_NAMESPACES as readonly string[]).includes(match[2])
    ? (match[2] as AuditNamespace)
    : "unknown";
  return { auditKey: `audit.${match[1]}`, namespace };
}

export function isAuditOperation(record: AuditOperation): boolean {
  return (
    record.type === "manage_data" &&
    (record.name ?? "").trim().toLowerCase().startsWith("audit.")
  );
}

function buildGroup(
  hash: string,
  operations: AuditOperation[],
  transaction: AuditTransaction | null
): AuditHistoryGroup {
  const issues: string[] = [];
  const parsed = operations.map((operation) => ({
    operation,
    parsed: parseAuditName(operation.name ?? ""),
  }));

  const keys = unique(
    parsed.map((entry) => entry.parsed?.auditKey).filter(isString)
  );
  const auditKey = keys[0] ?? null;
  if (keys.length > 1) {
    issues.push("Multiple audit keys appear in one transaction.");
  }

  const entries: AuditHistoryEntry[] = parsed
    .map(({ operation, parsed: parsedName }) => ({
      operationId: operation.id,
      dataName: operation.name ?? "",
      namespace: parsedName?.namespace ?? ("unknown" as const),
      valuePreview: formatAuditValue(parsedName?.namespace ?? "unknown", operation.value),
      deleted: operation.value === null,
    }))
    .sort(
      (left, right) =>
        namespaceRank(left.namespace) - namespaceRank(right.namespace) ||
        left.dataName.localeCompare(right.dataName)
    );

  const namespaces = new Set(entries.map((entry) => entry.namespace));
  const missing = AUDIT_NAMESPACES.filter((namespace) => !namespaces.has(namespace));

  if (auditKey) {
    for (const namespace of missing) {
      issues.push(`Missing audit entry: ${auditKey}.${namespace}.`);
    }
  } else {
    issues.push("No recognizable audit key was found for this transaction.");
  }

  for (const entry of entries) {
    if (entry.deleted) issues.push(`Deleted audit entry: ${entry.dataName}.`);
    if (entry.namespace === "unknown") {
      issues.push(`Unknown audit entry format: ${entry.dataName}.`);
    }
  }

  if (!transaction) {
    issues.push("Transaction receipt is unavailable for this write.");
  }

  const complete =
    Boolean(auditKey) &&
    Boolean(transaction) &&
    missing.length === 0 &&
    entries.every((entry) => !entry.deleted && entry.namespace !== "unknown");

  return {
    transactionHash: hash,
    ledger: transaction?.ledger ?? null,
    createdAt: transaction?.createdAt ?? operations[0]?.createdAt ?? "",
    sourceAccount: transaction?.sourceAccount ?? operations[0]?.sourceAccount ?? "",
    memo: transaction?.memo ?? null,
    taskReference:
      taskReferenceFromMemo(transaction?.memo) ??
      (auditKey ? auditKey.replace(/^audit\./, "") : null),
    auditKey,
    entries,
    complete,
    issues: unique(issues),
  };
}

function matchesAuditKey(group: AuditHistoryGroup, filter: string): boolean {
  const normalized = filter.trim().toLowerCase();
  if (!normalized) return true;
  if (group.auditKey) {
    const key = group.auditKey.toLowerCase();
    if (key === normalized || key === `audit.${normalized}`) return true;
  }
  return group.entries.some((entry) => entry.dataName.toLowerCase() === normalized);
}

function formatAuditValue(namespace: AuditEntryNamespace, value: string | null): string | null {
  if (value === null) return null;

  const bytes = Buffer.from(value, "base64");
  const decoded = bytes.toString("utf8");
  if (/^[\x20-\x7e]+$/.test(decoded) && decoded.length <= 64) return decoded;
  return `${value.slice(0, 16)}… (${bytes.length} bytes, ${namespace})`;
}

function taskReferenceFromMemo(memo: string | null | undefined): string | null {
  if (!memo) return null;
  const match = /^agentmesh:(v1\.[a-f0-9]{32}|[a-z0-9]{1,12})$/i.exec(memo.trim());
  return match ? match[1] : null;
}

function namespaceRank(namespace: AuditEntryNamespace): number {
  const index = (AUDIT_NAMESPACES as readonly string[]).indexOf(namespace);
  return index === -1 ? AUDIT_NAMESPACES.length : index;
}

function takeWhile<T>(values: T[], predicate: (value: T) => boolean): T[] {
  const result: T[] = [];
  for (const value of values) {
    if (!predicate(value)) break;
    result.push(value);
  }
  return result;
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

function isString(value: string | null | undefined): value is string {
  return typeof value === "string" && value.length > 0;
}

export class HorizonAuditHistorySource implements AuditHistorySource {
  private readonly server: Horizon.Server;
  private readonly timeoutMs: number;

  constructor(
    horizonUrl: string = STELLAR_TESTNET.horizonUrl,
    timeoutMs = DEFAULT_HORIZON_TIMEOUT_MS
  ) {
    this.server = new Horizon.Server(horizonUrl);
    this.timeoutMs = timeoutMs;
  }

  async fetchAccountOperationsPage(
    account: string,
    cursor: string | null,
    limit: number
  ): Promise<AuditOperationsPage> {
    const builder = this.server.operations().forAccount(account).order("desc").limit(limit);
    if (cursor) builder.cursor(cursor);

    const page = await withTimeout(builder.call(), this.timeoutMs);
    const records = page.records.map((record) =>
      mapOperation(record as unknown as Record<string, unknown>)
    );
    const last = records[records.length - 1];
    return {
      records,
      nextCursor: records.length === limit && last ? last.pagingToken : null,
    };
  }

  async loadTransactions(hashes: string[]): Promise<Map<string, AuditTransaction | null>> {
    const result = new Map<string, AuditTransaction | null>();
    const uniqueHashes = [...new Set(hashes)].filter(Boolean);

    for (let index = 0; index < uniqueHashes.length; index += TRANSACTION_BATCH_SIZE) {
      const batch = uniqueHashes.slice(index, index + TRANSACTION_BATCH_SIZE);
      const loaded = await Promise.all(
        batch.map(async (hash) => {
          try {
            const record = await withTimeout(
              this.server.transactions().transaction(hash).call(),
              this.timeoutMs
            );
            return [hash, mapTransaction(record as unknown as Record<string, unknown>)] as const;
          } catch (error) {
            if (isHorizonNotFound(error)) return [hash, null] as const;
            // A single missing receipt degrades to an incomplete group instead of
            // failing the whole page.
            return [hash, null] as const;
          }
        })
      );
      for (const [hash, transaction] of loaded) result.set(hash, transaction);
    }

    return result;
  }
}

function mapOperation(record: Record<string, unknown>): AuditOperation {
  return {
    id: stringField(record, "id") ?? "",
    pagingToken: stringField(record, "paging_token") ?? "",
    transactionHash: stringField(record, "transaction_hash") ?? "",
    type: stringField(record, "type") ?? "",
    sourceAccount: stringField(record, "source_account") ?? "",
    createdAt: stringField(record, "created_at") ?? "",
    name: stringField(record, "name"),
    value: record.value === null ? null : stringField(record, "value"),
  };
}

function mapTransaction(record: Record<string, unknown>): AuditTransaction {
  return {
    hash: stringField(record, "hash") ?? "",
    ledger: ledgerField(record),
    successful: record.successful === true,
    sourceAccount: stringField(record, "source_account") ?? "",
    memo: stringField(record, "memo"),
    memoType: stringField(record, "memo_type"),
    createdAt: stringField(record, "created_at") ?? "",
  };
}
