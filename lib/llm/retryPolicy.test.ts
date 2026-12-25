import assert from "node:assert/strict";
import { test } from "node:test";
import {
  classifyStatus,
  LlmProviderError,
  parseRetryAfterMs,
  withLlmRetry,
} from "./retryPolicy";

test("classifies provider statuses", () => {
  assert.equal(classifyStatus(429), "rate_limit");
  assert.equal(classifyStatus(408), "timeout");
  assert.equal(classifyStatus(401), "auth");
  assert.equal(classifyStatus(503), "provider");
  assert.equal(classifyStatus(400), "bad_request");
});

test("bounds Retry-After", () => {
  assert.equal(parseRetryAfterMs("2"), 2000);
  assert.equal(parseRetryAfterMs("600"), 5000);
  assert.equal(parseRetryAfterMs(null), undefined);
  assert.equal(parseRetryAfterMs("garbage"), undefined);
});

test("succeeds after throttling within the retry budget", async () => {
  let calls = 0;
  const result = await withLlmRetry("Groq", async () => {
    calls++;
    if (calls === 1) throw new LlmProviderError("Groq", "rate_limit", 429, 1);
    return "ok";
  });
  assert.equal(result, "ok");
  assert.equal(calls, 2);
});

test("does not retry invalid credentials", async () => {
  let calls = 0;
  await assert.rejects(
    withLlmRetry("Anthropic", async () => {
      calls++;
      throw new LlmProviderError("Anthropic", "auth", 401);
    }),
    /auth/
  );
  assert.equal(calls, 1);
});

test("stops after exhausted retries", async () => {
  let calls = 0;
  await assert.rejects(
    withLlmRetry("Groq", async () => {
      calls++;
      throw new LlmProviderError("Groq", "provider", 503, 1);
    }),
    /provider/
  );
  assert.equal(calls, 3);
});

test("honours cancellation", async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    withLlmRetry(
      "Groq",
      async (signal) => {
        throw signal.reason;
      },
      { signal: controller.signal }
    ),
    /cancelled/
  );
});
