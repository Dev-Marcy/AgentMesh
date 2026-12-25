/**
 * LLM wrapper — uses Groq (free tier) when GROQ_API_KEY is set,
 * falls back to Anthropic when ANTHROPIC_API_KEY is set.
 * Interface is identical for all callers.
 */

import {
  classifyStatus,
  LlmProviderError,
  parseRetryAfterMs,
  withLlmRetry,
} from "./retryPolicy";

const GROQ_MODEL = "openai/gpt-oss-120b";

import { modelConfig } from "@/lib/config/runtime";

export type ClaudeMessage = {
  role: "user" | "assistant";
  content: string;
};

export async function callClaude(
  system: string,
  messages: ClaudeMessage[],
  maxTokens = 1024
): Promise<string> {
  const { provider, apiKey } = modelConfig(process.env);
  if (provider === "groq") {
    return callGroq(apiKey, system, messages, maxTokens);
  }
  return callAnthropic(apiKey, system, messages, maxTokens);
}

/* ── Groq (OpenAI-compatible, free tier) ──────────────────────────────────── */
async function callGroq(
  apiKey: string,
  system: string,
  messages: ClaudeMessage[],
  maxTokens: number
): Promise<string> {
  const res = await withLlmRetry("Groq", (signal) =>
    fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: GROQ_MODEL,
      max_completion_tokens: maxTokens,
      reasoning_effort: "low",
      include_reasoning: false,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: system },
        ...messages,
      ],
    }),
      signal,
    }).then(async (response) => {
      if (!response.ok) {
        // Drain without exposing the upstream body in the error.
        await response.text().catch(() => "");
        throw new LlmProviderError(
          "Groq",
          classifyStatus(response.status),
          response.status,
          parseRetryAfterMs(response.headers.get("retry-after"))
        );
      }
      return response;
    })
  );

  const data = (await res.json()) as {
    choices: { finish_reason: string; message: { content: string | null } }[];
  };
  const choice = data.choices[0];
  if (!choice?.message.content || choice.finish_reason === "length") {
    throw new LlmProviderError("Groq", "provider");
  }
  return choice.message.content;
}

/* ── Anthropic (fallback) ──────────────────────────────────────────────────── */
async function callAnthropic(
  apiKey: string,
  system: string,
  messages: ClaudeMessage[],
  maxTokens: number
): Promise<string> {
  const { default: Anthropic } = await import("@anthropic-ai/sdk");
  const client = new Anthropic({
    apiKey,
    maxRetries: 0,
  });
  const response = await withLlmRetry("Anthropic", (signal) =>
    client.messages
      .create(
        {
          model: "claude-haiku-4-5",
    max_tokens: maxTokens,
    system: [
      {
        type: "text",
        text: system,
        cache_control: { type: "ephemeral" },
      },
    ],
          messages,
        },
        { signal }
      )
      .catch((error: unknown) => {
        const status =
          typeof error === "object" && error !== null && "status" in error
            ? Number((error as { status: unknown }).status)
            : NaN;
        if (Number.isFinite(status)) {
          throw new LlmProviderError("Anthropic", classifyStatus(status), status);
        }
        throw error;
      })
  );
  const block = response.content[0];
  if (!block || block.type !== "text" || !block.text) {
    throw new LlmProviderError("Anthropic", "provider");
  }
  return block.text;
}
