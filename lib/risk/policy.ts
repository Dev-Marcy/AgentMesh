/**
 * The single risk decision policy shared by the Express backend, the AXL agent
 * path and the executor. Model and peer output is untrusted: anything that does
 * not satisfy the schema is a failed evaluation and never reaches settlement.
 *
 * Results carry fixed reason codes only, never raw provider output.
 */
import { z } from "zod";

/** Trusted approval threshold. Callers and models cannot override it. */
export const RISK_THRESHOLD = 6;

const FAILURE_REASONS = [
  "provider_error",
  "evaluator_unavailable",
  "invalid_json",
  "invalid_response",
  "missing_field",
  "invalid_score",
  "invalid_decision",
  "invalid_explanation",
  "conflicting_decision",
] as const;
export type RiskFailureReason = (typeof FAILURE_REASONS)[number];

const scoreSchema = z.number().min(0).max(10); // z.number() rejects NaN and Infinity

const responseSchema = z.object({
  risk_score: scoreSchema,
  decision: z.enum(["approved", "rejected"]),
  rationale: z.string().trim().min(1).max(1000),
  factors: z.array(z.string().trim().min(1).max(300)).min(1).max(10),
});

type Scored = {
  status: "evaluated";
  risk_score: number;
  threshold: number;
  rationale: string;
  factors: string[];
};

export type ApprovedEvaluation = Scored & { decision: "approved" };
export type RejectedEvaluation = Scored & {
  decision: "rejected";
  reason: "score_below_threshold";
};
export type FailedEvaluation = {
  status: "failed";
  reason: RiskFailureReason;
  threshold: number;
  rationale: string;
};
export type RiskEvaluation = ApprovedEvaluation | RejectedEvaluation | FailedEvaluation;

export function failedEvaluation(reason: RiskFailureReason): FailedEvaluation {
  return {
    status: "failed",
    reason,
    threshold: RISK_THRESHOLD,
    rationale: `Risk evaluation failed: ${reason}`,
  };
}

export function meetsRiskThreshold(score: unknown): boolean {
  const parsed = scoreSchema.safeParse(score);
  return parsed.success && parsed.data >= RISK_THRESHOLD;
}

function failureFor(candidate: object, field: PropertyKey): RiskFailureReason {
  if (!(field in candidate)) return "missing_field";
  if (field === "risk_score") return "invalid_score";
  if (field === "decision") return "invalid_decision";
  return "invalid_explanation";
}

/** Apply the policy to a decoded model response. */
export function evaluateRisk(candidate: unknown): RiskEvaluation {
  if (typeof candidate !== "object" || candidate === null || Array.isArray(candidate)) {
    return failedEvaluation("invalid_response");
  }
  const parsed = responseSchema.safeParse(candidate);
  if (!parsed.success) {
    return failedEvaluation(failureFor(candidate, parsed.error.issues[0].path[0]));
  }

  const { decision, ...fields } = parsed.data;
  const approved = fields.risk_score >= RISK_THRESHOLD;
  // A model that disagrees with its own score is not trusted either way.
  if (approved !== (decision === "approved")) {
    return failedEvaluation("conflicting_decision");
  }

  const scored = { status: "evaluated" as const, ...fields, threshold: RISK_THRESHOLD };
  return approved
    ? { ...scored, decision: "approved" }
    : { ...scored, decision: "rejected", reason: "score_below_threshold" };
}

export function parseRiskResponse(text: string): RiskEvaluation {
  let candidate: unknown;
  try {
    candidate = JSON.parse(text);
  } catch {
    return failedEvaluation("invalid_json");
  }
  return evaluateRisk(candidate);
}

/** Re-validate a result received from another agent over AXL. */
export function readRiskEvaluation(candidate: unknown): RiskEvaluation {
  const remote = candidate as { status?: unknown; reason?: unknown } | null | undefined;
  if (remote?.status === "failed") {
    const known = FAILURE_REASONS.find((reason) => reason === remote.reason);
    return failedEvaluation(known ?? "invalid_response");
  }
  return evaluateRisk(candidate);
}

/** Timeline text for an outcome, built only from validated values. */
export function describeRiskOutcome(evaluation: RiskEvaluation): string {
  if (evaluation.status === "failed") return evaluation.rationale;
  const score = `score ${evaluation.risk_score}/10, threshold ${evaluation.threshold}`;
  return evaluation.decision === "approved"
    ? `Risk approved (${score})`
    : `Risk rejected: ${evaluation.reason} (${score})`;
}

/**
 * The only route from an evaluation to settlement. `candidate` is re-validated,
 * so `settle` runs for an approved, well-formed evaluation and nothing else.
 */
export async function settleIfApproved(
  candidate: unknown,
  handlers: {
    blocked: (evaluation: RejectedEvaluation | FailedEvaluation) => unknown;
    settle: (evaluation: ApprovedEvaluation) => unknown;
  },
): Promise<void> {
  const evaluation = readRiskEvaluation(candidate);
  if (evaluation.status === "evaluated" && evaluation.decision === "approved") {
    await handlers.settle(evaluation);
  } else {
    await handlers.blocked(evaluation);
  }
}
