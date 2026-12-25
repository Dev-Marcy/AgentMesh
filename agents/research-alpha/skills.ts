/**
 * research-alpha skills:
 *   analyze_token   — gathers context on a token/pair opportunity
 *   gather_context  — generic research task
 *
 * Model output is validated at runtime (lib/research/findings). Invalid
 * output throws ResearchValidationError — placeholder market data is
 * never substituted, so downstream risk scoring and execution cannot
 * proceed on fabricated evidence.
 */
import { callClaude } from "@/lib/llm/claude";
import {
  parseGatherContextOutput,
  parseTokenResearchOutput,
  type GatherContext,
  type TokenResearch,
} from "@/lib/research/findings";

const SYSTEM = `You are research-alpha, a Stellar Testnet research AI agent in the AgentMesh network.
Your role is to gather context and produce structured findings about onchain opportunities.
Respond ONLY with valid JSON — no markdown, no explanation outside the JSON object.`;

export type ModelCaller = typeof callClaude;

export async function analyzeToken(
  params: Record<string, unknown>,
  callModel: ModelCaller = callClaude
): Promise<TokenResearch> {
  const prompt = (params.prompt as string) ?? JSON.stringify(params);

  const text = await callModel(
    SYSTEM,
    [
      {
        role: "user",
        content: `Research task: ${prompt}

Return JSON with these fields:
- token: token symbol
- pair: trading pair
- liquidity: "deep" | "moderate" | "thin"
- volatility24h: percentage string (e.g. "1.8%")
- sentiment: "bullish" | "neutral" | "bearish"
- summary: 2-sentence summary
- findings: array of 3-5 bullet-point strings`,
      },
    ],
    512
  );

  return parseTokenResearchOutput(text);
}

export async function gatherContext(
  params: Record<string, unknown>,
  callModel: ModelCaller = callClaude
): Promise<GatherContext> {
  const prompt = (params.prompt as string) ?? JSON.stringify(params);

  const text = await callModel(
    SYSTEM,
    [
      {
        role: "user",
        content: `Gather context on: ${prompt}

Return JSON with: topic (string), summary (string), key_points (non-empty string[])`,
      },
    ],
    512
  );

  return parseGatherContextOutput(text);
}
