/**
 * Shared timeout / transient-retry policy for LLM providers (issue #29).
 *
 * One bounded deadline covers the whole model call, including retries.
 * Only transient failures (rate limits, timeouts, provider 5xx and
 * network errors) are retried, within a small documented budget:
 * at most MAX_RETRIES retries, honouring a bounded Retry-After.
 * Cancellation always wins and is never retried.
 */

export const LLM_DEADLINE_MS = 30_000;
export const LLM_MAX_RETRIES = 2;
export const LLM_MAX_RETRY_AFTER_MS = 5_000;
const BASE_BACKOFF_MS = 500;

export type LlmFailureKind =
  | "rate_limit"
  | "timeout"
  | "provider"
  | "auth"
  | "bad_request"
  | "cancelled"
  | "unknown";

export class LlmProviderError extends Error {
  readonly kind: LlmFailureKind;
  readonly status?: number;
  readonly retryAfterMs?: number;

  constructor(provider: string, kind: LlmFailureKind, status?: number, retryAfterMs?: number) {
    // Never include the upstream response body: it can leak provider
    // internals into user-visible errors.
    super(
      status === undefined
        ? `${provider} request failed (${kind})`
        : `${provider} request failed (${kind}, HTTP ${status})`
    );
    this.name = "LlmProviderError";
    this.kind = kind;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

export function classifyStatus(status: number): LlmFailureKind {
  if (status === 429) return "rate_limit";
  if (status === 408) return "timeout";
  if (status === 401 || status === 403) return "auth";
  if (status >= 500) return "provider";
  if (status >= 400) return "bad_request";
  return "unknown";
}

export function isTransient(kind: LlmFailureKind): boolean {
  return kind === "rate_limit" || kind === "timeout" || kind === "provider";
}

/** Parse a Retry-After header (seconds or HTTP date), bounded. */
export function parseRetryAfterMs(value: string | null, now = Date.now()): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - now;
  if (!Number.isFinite(ms) || ms < 0) return undefined;
  return Math.min(ms, LLM_MAX_RETRY_AFTER_MS);
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Run `attempt` under one overall deadline, retrying transient
 * LlmProviderErrors (and raw network TypeErrors) up to the budget.
 * `attempt` receives a signal that fires on deadline or cancellation.
 */
export async function withLlmRetry<T>(
  provider: string,
  attempt: (signal: AbortSignal) => Promise<T>,
  options: { deadlineMs?: number; maxRetries?: number; signal?: AbortSignal } = {}
): Promise<T> {
  const deadlineMs = options.deadlineMs ?? LLM_DEADLINE_MS;
  const maxRetries = options.maxRetries ?? LLM_MAX_RETRIES;
  const deadline = AbortSignal.timeout(deadlineMs);
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;

  for (let tryIndex = 0; ; tryIndex++) {
    try {
      return await attempt(signal);
    } catch (error) {
      if (options.signal?.aborted) {
        throw new LlmProviderError(provider, "cancelled");
      }
      const kind =
        error instanceof LlmProviderError
          ? error.kind
          : deadline.aborted
            ? "timeout"
            : error instanceof TypeError
              ? "provider"
              : "unknown";
      if (!isTransient(kind) || tryIndex >= maxRetries || deadline.aborted) {
        throw error instanceof LlmProviderError
          ? error
          : new LlmProviderError(provider, kind);
      }
      const retryAfter =
        error instanceof LlmProviderError ? error.retryAfterMs : undefined;
      const backoff = Math.min(
        retryAfter ?? BASE_BACKOFF_MS * 2 ** tryIndex,
        LLM_MAX_RETRY_AFTER_MS
      );
      await sleep(backoff, signal).catch(() => {
        throw new LlmProviderError(
          provider,
          options.signal?.aborted ? "cancelled" : "timeout"
        );
      });
    }
  }
}
