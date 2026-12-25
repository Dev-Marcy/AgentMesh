/**
 * Typed skill catalogue shared by agent runners and capability-based dispatch.
 *
 * Skill names are the existing A2A wire names and must not change.
 */
import { z } from "zod";
import type { AgentCapability, AgentRole } from "@/lib/types";

export const SKILL_NAMES = [
  "analyze_token",
  "gather_context",
  "score_risk",
  "decide_go_no_go",
  "execute_intent",
] as const;
export type SkillName = (typeof SKILL_NAMES)[number];

export const AnalyzeTokenInputSchema = z.object({
  task_id: z.string().optional(),
  prompt: z.string().min(1),
  category: z.string().optional(),
  token: z.string().optional(),
});
export type AnalyzeTokenInput = z.infer<typeof AnalyzeTokenInputSchema>;

export const AnalyzeTokenResultSchema = z.object({
  token: z.string(),
  pair: z.string(),
  liquidity: z.string(),
  volatility24h: z.string(),
  sentiment: z.string(),
  summary: z.string(),
  findings: z.array(z.string()),
});
export type AnalyzeTokenResult = z.infer<typeof AnalyzeTokenResultSchema>;

export const GatherContextInputSchema = z.object({
  task_id: z.string().optional(),
  prompt: z.string().min(1),
});
export type GatherContextInput = z.infer<typeof GatherContextInputSchema>;

export const GatherContextResultSchema = z.object({
  topic: z.string(),
  summary: z.string(),
  key_points: z.array(z.string()),
});
export type GatherContextResult = z.infer<typeof GatherContextResultSchema>;

export const ScoreRiskInputSchema = z.object({
  task_id: z.string().optional(),
  findings: z.record(z.string(), z.unknown()),
  threshold: z.number().optional(),
});
export type ScoreRiskInput = z.infer<typeof ScoreRiskInputSchema>;

export const ScoreRiskResultSchema = z.object({
  risk_score: z.number(),
  decision: z.enum(["approved", "rejected"]),
  threshold: z.number(),
  rationale: z.string(),
  factors: z.array(z.string()),
});
export type ScoreRiskResult = z.infer<typeof ScoreRiskResultSchema>;

export const DecideGoNoGoInputSchema = z.object({
  task_id: z.string().optional(),
  approved: z.boolean(),
  rationale: z.string().optional(),
});
export type DecideGoNoGoInput = z.infer<typeof DecideGoNoGoInputSchema>;

export const DecideGoNoGoResultSchema = z.object({
  decision: z.enum(["go", "no-go"]),
  reason: z.string(),
});
export type DecideGoNoGoResult = z.infer<typeof DecideGoNoGoResultSchema>;

export const ExecuteIntentInputSchema = z.object({
  task_id: z.string().min(1),
  approved: z.boolean(),
  risk_score: z.number().optional(),
  risk_rationale: z.string().optional(),
  original_prompt: z.string().optional(),
  findings: z.record(z.string(), z.unknown()).optional(),
  requesting_peer: z.string().optional(),
});
export type ExecuteIntentInput = z.infer<typeof ExecuteIntentInputSchema>;

export const ExecuteIntentResultSchema = z.object({
  status: z.enum(["accepted", "skipped"]),
  taskId: z.string().optional(),
  reason: z.string().optional(),
  network: z.string().optional(),
});
export type ExecuteIntentResult = z.infer<typeof ExecuteIntentResultSchema>;

export type SkillDefinition = {
  name: SkillName;
  role: AgentRole;
  capabilities: readonly AgentCapability[];
  input: z.ZodType;
  result: z.ZodType;
};

export const SKILL_CATALOGUE: Record<SkillName, SkillDefinition> = {
  analyze_token: {
    name: "analyze_token",
    role: "researcher",
    capabilities: ["research"],
    input: AnalyzeTokenInputSchema,
    result: AnalyzeTokenResultSchema,
  },
  gather_context: {
    name: "gather_context",
    role: "researcher",
    capabilities: ["research"],
    input: GatherContextInputSchema,
    result: GatherContextResultSchema,
  },
  score_risk: {
    name: "score_risk",
    role: "evaluator",
    capabilities: ["risk"],
    input: ScoreRiskInputSchema,
    result: ScoreRiskResultSchema,
  },
  decide_go_no_go: {
    name: "decide_go_no_go",
    role: "evaluator",
    capabilities: ["risk"],
    input: DecideGoNoGoInputSchema,
    result: DecideGoNoGoResultSchema,
  },
  execute_intent: {
    name: "execute_intent",
    role: "executor",
    capabilities: ["execution"],
    input: ExecuteIntentInputSchema,
    result: ExecuteIntentResultSchema,
  },
};

export function isSkillName(name: string): name is SkillName {
  return Object.prototype.hasOwnProperty.call(SKILL_CATALOGUE, name);
}

export function getSkillDefinition(name: string): SkillDefinition | undefined {
  return isSkillName(name) ? SKILL_CATALOGUE[name] : undefined;
}

export type SkillRejectionReason =
  | "unknown_skill"
  | "role_mismatch"
  | "missing_capabilities";

/** Structured error for rejecting an invalid runner skill registration. */
export class SkillRegistrationError extends Error {
  constructor(
    public readonly reason: SkillRejectionReason,
    public readonly skill: string,
    public readonly missingCapabilities: string[],
    message: string
  ) {
    super(message);
    this.name = "SkillRegistrationError";
  }
}
