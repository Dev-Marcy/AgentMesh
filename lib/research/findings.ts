/**
 * Runtime validation for research-alpha model output.
 *
 * Model output is untrusted input (see CONTRIBUTING.md). A research result
 * is only usable as evidence for risk scoring / execution when it matches
 * the expected shape exactly; anything else is missing or unusable
 * evidence and must surface as an actionable research failure instead of
 * being replaced with placeholder market data.
 */
import { z } from "zod";

const nonEmptyString = z.string().trim().min(1);

export const TokenResearchSchema = z
  .object({
    token: nonEmptyString,
    pair: nonEmptyString,
    liquidity: z.enum(["deep", "moderate", "thin"]),
    volatility24h: nonEmptyString.regex(
      /^\d+(?:\.\d+)?%$/,
      'expected a percentage string such as "1.8%"'
    ),
    sentiment: z.enum(["bullish", "neutral", "bearish"]),
    summary: nonEmptyString,
    findings: z.array(nonEmptyString).min(1),
  })
  .strict();
export type TokenResearch = z.infer<typeof TokenResearchSchema>;

export const GatherContextSchema = z
  .object({
    topic: nonEmptyString,
    summary: nonEmptyString,
    key_points: z.array(nonEmptyString).min(1),
  })
  .strict();
export type GatherContext = z.infer<typeof GatherContextSchema>;

/**
 * Raised when research output cannot be used as evidence. The message is
 * written for the task timeline: it says what was wrong and that no
 * downstream scoring or execution may proceed on it.
 */
export class ResearchValidationError extends Error {
  readonly skill: string;
  readonly issues: string[];

  constructor(skill: string, issues: string[]) {
    super(
      `Research failed (${skill}): model output was missing or unusable ` +
        `evidence (${issues.join("; ")}). No findings were recorded, and ` +
        `risk scoring and execution were stopped. Retry the task or ` +
        `check the research model configuration.`
    );
    this.name = "ResearchValidationError";
    this.skill = skill;
    this.issues = issues;
  }
}

function describeIssues(error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const path = issue.path.join(".");
    return path ? `${path}: ${issue.message}` : issue.message;
  });
}

function parseModelJson(skill: string, text: string): unknown {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ResearchValidationError(skill, [
      "response was not valid JSON",
    ]);
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ResearchValidationError(skill, [
      "response was not a JSON object",
    ]);
  }
  return parsed;
}

/** Validate an already-parsed analyze_token result (e.g. from a delegated agent). */
export function validateTokenResearch(value: unknown): TokenResearch {
  const result = TokenResearchSchema.safeParse(value);
  if (!result.success) {
    throw new ResearchValidationError(
      "analyze_token",
      describeIssues(result.error)
    );
  }
  return result.data;
}

/** Validate an already-parsed gather_context result. */
export function validateGatherContext(value: unknown): GatherContext {
  const result = GatherContextSchema.safeParse(value);
  if (!result.success) {
    throw new ResearchValidationError(
      "gather_context",
      describeIssues(result.error)
    );
  }
  return result.data;
}

/** Parse and validate raw analyze_token model output. Throws on any defect. */
export function parseTokenResearchOutput(text: string): TokenResearch {
  return validateTokenResearch(parseModelJson("analyze_token", text));
}

/** Parse and validate raw gather_context model output. Throws on any defect. */
export function parseGatherContextOutput(text: string): GatherContext {
  return validateGatherContext(parseModelJson("gather_context", text));
}
