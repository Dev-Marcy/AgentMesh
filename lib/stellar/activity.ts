import { STELLAR_TESTNET } from "./config";
import { isValidStellarPublicKey } from "./validation";

export type ActivitySource = "payments" | "effects";
export type ActivityPromptSource = ActivitySource | "all";
export type ActivityDirection = "in" | "out" | "self" | "unknown";

export type NormalizedAsset = {
  type: string;
  code: string;
  issuer: string | null;
};

export type NormalizedActivity = {
  id: string;
  pagingToken: string;
  source: ActivitySource;
  /** Raw Horizon record type, kept even when unrecognized. */
  recordType: string;
  /** Normalized event kind (payment, credit, debit, …). */
  kind: string;
  /** False when the record type is not recognized; the record is still preserved. */
  known: boolean;
  direction: ActivityDirection;
  counterparty: string | null;
  /** Exact decimal amount string from Horizon. Never converted to a JS number. */
  amount: string | null;
  asset: NormalizedAsset | null;
  createdAt: string;
  transactionHash: string | null;
  successful: boolean | null;
  raw: Record<string, unknown>;
};

export type ActivityCursors = Partial<Record<ActivitySource, string>>;

export type ActivityQuery = {
  account: string;
  source?: ActivityPromptSource;
  cursor?: string | ActivityCursors;
  limit?: number;
  maxPages?: number;
  horizonUrl?: string;
  fetchImpl?: FetchLike;
};

export type AccountActivityResult = {
  account: string;
  items: NormalizedActivity[];
  nextCursors: ActivityCursors;
  pages: number;
  truncated: boolean;
};

export type FetchLike = (
  input: string,
  init?: { headers?: Record<string, string> }
) => Promise<{
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
}>;

export type ActivityErrorCode =
  | "invalid_account"
  | "invalid_network"
  | "rate_limited"
  | "unavailable";

export class ActivityError extends Error {
  readonly code: ActivityErrorCode;
  readonly status?: number;
  readonly retryAfterSeconds?: number;

  constructor(
    code: ActivityErrorCode,
    message: string,
    options?: { status?: number; retryAfterSeconds?: number }
  ) {
    super(message);
    this.name = "ActivityError";
    this.code = code;
    this.status = options?.status;
    this.retryAfterSeconds = options?.retryAfterSeconds;
  }
}

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 200;
const DEFAULT_MAX_PAGES = 5;
const MAX_PAGES_CAP = 25;
const NATIVE_ASSET: NormalizedAsset = { type: "native", code: "XLM", issuer: null };

type SourcePage = {
  items: NormalizedActivity[];
  nextCursor: string | null;
  pages: number;
  truncated: boolean;
};

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function asString(value: unknown): string | null {
  if (typeof value === "string" && value.length > 0) return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

function normalizeAsset(
  assetType: unknown,
  assetCode: unknown,
  assetIssuer: unknown
): NormalizedAsset | null {
  const type = asString(assetType);
  if (!type) return null;
  if (type === "native") return { ...NATIVE_ASSET };
  const code = asString(assetCode);
  if (!code) return null;
  return {
    type,
    code,
    issuer: asString(assetIssuer),
  };
}

function directionForTransfer(
  account: string,
  from: string | null,
  to: string | null
): { direction: ActivityDirection; counterparty: string | null } {
  if (from === account && to === account) {
    return { direction: "self", counterparty: account };
  }
  if (from === account) {
    return { direction: "out", counterparty: to };
  }
  if (to === account) {
    return { direction: "in", counterparty: from };
  }
  return { direction: "unknown", counterparty: null };
}

function extractTransactionHash(record: Record<string, unknown>): string | null {
  const direct = asString(record.transaction_hash);
  if (direct) return direct;
  const links = asRecord(record._links);
  const transaction = asRecord(links.transaction);
  const href = asString(transaction.href);
  if (!href) return null;
  const match = href.match(/\/transactions\/([^/?#]+)/);
  return match ? match[1] : null;
}

function recordBase(
  source: ActivitySource,
  record: Record<string, unknown>
): Pick<
  NormalizedActivity,
  | "id"
  | "pagingToken"
  | "source"
  | "recordType"
  | "createdAt"
  | "transactionHash"
  | "successful"
  | "raw"
> {
  const id = asString(record.id) ?? asString(record.paging_token) ?? "";
  return {
    id,
    pagingToken: asString(record.paging_token) ?? id,
    source,
    recordType: asString(record.type) ?? "unknown",
    createdAt: asString(record.created_at) ?? "",
    transactionHash: extractTransactionHash(record),
    successful:
      typeof record.transaction_successful === "boolean"
        ? record.transaction_successful
        : null,
    raw: record,
  };
}

/** Normalize one record from Horizon's /accounts/{id}/payments response. */
export function normalizePaymentRecord(
  account: string,
  rawRecord: unknown
): NormalizedActivity {
  const record = asRecord(rawRecord);
  const base = recordBase("payments", record);

  switch (base.recordType) {
    case "payment":
    case "path_payment_strict_receive":
    case "path_payment_strict_send": {
      const { direction, counterparty } = directionForTransfer(
        account,
        asString(record.from),
        asString(record.to)
      );
      return {
        ...base,
        kind: "payment",
        known: true,
        direction,
        counterparty,
        amount: asString(record.amount),
        asset: normalizeAsset(record.asset_type, record.asset_code, record.asset_issuer),
      };
    }
    case "create_account": {
      const { direction, counterparty } = directionForTransfer(
        account,
        asString(record.funder),
        asString(record.account)
      );
      return {
        ...base,
        kind: "create_account",
        known: true,
        direction,
        counterparty,
        amount: asString(record.starting_balance),
        asset: { ...NATIVE_ASSET },
      };
    }
    case "account_merge": {
      const { direction, counterparty } = directionForTransfer(
        account,
        asString(record.account),
        asString(record.into)
      );
      return {
        ...base,
        kind: "account_merge",
        known: true,
        direction,
        counterparty,
        amount: null,
        asset: { ...NATIVE_ASSET },
      };
    }
    default:
      return {
        ...base,
        kind: base.recordType,
        known: false,
        direction: "unknown",
        counterparty: null,
        amount: null,
        asset: null,
      };
  }
}

/** Normalize one record from Horizon's /accounts/{id}/effects response. */
export function normalizeEffectRecord(
  account: string,
  rawRecord: unknown
): NormalizedActivity {
  const record = asRecord(rawRecord);
  const base = recordBase("effects", record);
  const effectAccount = asString(record.account);
  const appliesToAccount = effectAccount === null || effectAccount === account;

  switch (base.recordType) {
    case "account_credited": {
      return {
        ...base,
        kind: "credit",
        known: true,
        direction: appliesToAccount ? "in" : "unknown",
        counterparty: null,
        amount: asString(record.amount),
        asset: normalizeAsset(record.asset_type, record.asset_code, record.asset_issuer),
      };
    }
    case "account_debited": {
      return {
        ...base,
        kind: "debit",
        known: true,
        direction: appliesToAccount ? "out" : "unknown",
        counterparty: null,
        amount: asString(record.amount),
        asset: normalizeAsset(record.asset_type, record.asset_code, record.asset_issuer),
      };
    }
    case "account_created": {
      return {
        ...base,
        kind: "account_created",
        known: true,
        direction: appliesToAccount ? "in" : "unknown",
        counterparty: null,
        amount: asString(record.starting_balance),
        asset: { ...NATIVE_ASSET },
      };
    }
    default:
      return {
        ...base,
        kind: base.recordType,
        known: false,
        direction: "unknown",
        counterparty: null,
        amount: null,
        asset: null,
      };
  }
}

function normalizeRecord(
  source: ActivitySource,
  account: string,
  record: unknown
): NormalizedActivity {
  return source === "payments"
    ? normalizePaymentRecord(account, record)
    : normalizeEffectRecord(account, record);
}

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds);
  const timestamp = Date.parse(value);
  if (Number.isFinite(timestamp)) {
    return Math.max(0, Math.ceil((timestamp - Date.now()) / 1000));
  }
  return undefined;
}

function assertTestnetHorizon(horizonUrl: string): void {
  let hostname: string;
  try {
    hostname = new URL(horizonUrl).hostname.toLowerCase();
  } catch {
    throw new ActivityError("invalid_network", "Horizon URL is not valid.");
  }
  if (hostname === "horizon.stellar.org") {
    throw new ActivityError(
      "invalid_network",
      "AgentMesh monitoring reads Stellar Testnet Horizon only."
    );
  }
}

function clampInteger(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number
): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

async function requestRecords(fetchImpl: FetchLike, url: string): Promise<unknown[]> {
  let response: Awaited<ReturnType<FetchLike>>;
  try {
    response = await fetchImpl(url, { headers: { Accept: "application/json" } });
  } catch {
    throw new ActivityError("unavailable", "Stellar Testnet Horizon could not be reached.");
  }
  if (response.status === 429) {
    const retryAfterSeconds = parseRetryAfter(response.headers.get("retry-after"));
    throw new ActivityError(
      "rate_limited",
      "Horizon rate-limited this read. Wait a moment and refresh.",
      { retryAfterSeconds }
    );
  }
  if (!response.ok) {
    throw new ActivityError("unavailable", `Horizon returned HTTP ${response.status}.`, {
      status: response.status,
    });
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new ActivityError("unavailable", "Horizon returned an invalid response.");
  }
  const embedded = asRecord(asRecord(body)._embedded);
  if (!Array.isArray(embedded.records)) {
    throw new ActivityError("unavailable", "Horizon response did not include activity records.");
  }
  return embedded.records;
}

async function fetchSourcePages(options: {
  account: string;
  source: ActivitySource;
  horizonUrl: string;
  fetchImpl: FetchLike;
  limit: number;
  maxPages: number;
  cursor?: string;
}): Promise<SourcePage> {
  const { account, source, horizonUrl, fetchImpl, limit, maxPages } = options;
  const base = horizonUrl.replace(/\/+$/, "");
  const seenTokens = new Set<string>();
  const seenIds = new Set<string>();
  const items: NormalizedActivity[] = [];
  let cursor = options.cursor;
  let pages = 0;
  let nextCursor: string | null = null;
  let truncated = false;

  while (pages < maxPages) {
    const url = new URL(`${base}/accounts/${encodeURIComponent(account)}/${source}`);
    url.searchParams.set("order", "desc");
    url.searchParams.set("limit", String(limit));
    if (cursor) url.searchParams.set("cursor", cursor);

    const records = await requestRecords(fetchImpl, url.toString());
    pages += 1;

    if (records.length === 0) {
      nextCursor = null;
      break;
    }

    let newCount = 0;
    for (const record of records) {
      const normalized = normalizeRecord(source, account, record);
      const tokenKey = normalized.pagingToken || normalized.id;
      if (!tokenKey || seenTokens.has(tokenKey) || (normalized.id && seenIds.has(normalized.id))) {
        continue;
      }
      seenTokens.add(tokenKey);
      if (normalized.id) seenIds.add(normalized.id);
      items.push(normalized);
      newCount += 1;
    }

    const lastRecord = asRecord(records[records.length - 1]);
    const lastToken = asString(lastRecord.paging_token) ?? asString(lastRecord.id);

    // Duplicate-page guard: stop if a page adds nothing new or repeats the cursor.
    if (newCount === 0 || !lastToken || lastToken === cursor) {
      nextCursor = null;
      break;
    }

    if (records.length < limit) {
      nextCursor = null;
      break;
    }

    cursor = lastToken;
    nextCursor = lastToken;

    if (pages >= maxPages) {
      truncated = true;
    }
  }

  return { items, nextCursor, pages, truncated };
}

function compareActivity(a: NormalizedActivity, b: NormalizedActivity): number {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
  if (a.pagingToken !== b.pagingToken) return a.pagingToken < b.pagingToken ? 1 : -1;
  return 0;
}

/**
 * Read account payments and/or effects from Stellar Testnet Horizon.
 * Paginates with cursors, deduplicates duplicate pages, and normalizes records.
 * This function is read-only: it never signs, submits, or reads executor secrets.
 */
export async function fetchAccountActivity(options: ActivityQuery): Promise<AccountActivityResult> {
  const account = (options.account ?? "").trim();
  if (!isValidStellarPublicKey(account)) {
    throw new ActivityError(
      "invalid_account",
      "Account must be a valid Stellar public key (G...)."
    );
  }

  const horizonUrl = options.horizonUrl ?? STELLAR_TESTNET.horizonUrl;
  assertTestnetHorizon(horizonUrl);

  const fetchImpl =
    options.fetchImpl ?? (globalThis.fetch as unknown as FetchLike | undefined);
  if (typeof fetchImpl !== "function") {
    throw new ActivityError("unavailable", "No HTTP client is available to read Horizon.");
  }

  const limit = clampInteger(options.limit, DEFAULT_LIMIT, 1, MAX_LIMIT);
  const maxPages = clampInteger(options.maxPages, DEFAULT_MAX_PAGES, 1, MAX_PAGES_CAP);
  const requestedSource = options.source ?? "all";
  const sources: ActivitySource[] =
    requestedSource === "all" ? ["payments", "effects"] : [requestedSource];

  const cursorFor = (source: ActivitySource): string | undefined => {
    if (typeof options.cursor === "string") return options.cursor;
    if (options.cursor && typeof options.cursor === "object") return options.cursor[source];
    return undefined;
  };

  const pagesBySource = await Promise.all(
    sources.map(async (source) => {
      const page = await fetchSourcePages({
        account,
        source,
        horizonUrl,
        fetchImpl,
        limit,
        maxPages,
        cursor: cursorFor(source),
      });
      return [source, page] as const;
    })
  );

  const items = pagesBySource
    .flatMap(([, page]) => page.items)
    .sort(compareActivity);

  const nextCursors: ActivityCursors = {};
  let pages = 0;
  let truncated = false;
  for (const [source, page] of pagesBySource) {
    pages += page.pages;
    truncated = truncated || page.truncated;
    if (page.nextCursor) nextCursors[source] = page.nextCursor;
  }

  return { account, items, nextCursors, pages, truncated };
}
