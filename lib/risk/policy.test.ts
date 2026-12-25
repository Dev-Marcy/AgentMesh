import assert from "node:assert/strict";
import test from "node:test";
import { scoreRisk } from "@/agents/risk-sentinel/skills";
import {
  describeRiskOutcome,
  parseRiskResponse,
  RISK_THRESHOLD,
  settleIfApproved,
  type RiskEvaluation,
} from "./policy";

const valid = {
  risk_score: 8,
  decision: "approved",
  rationale: "Liquid market with low volatility.",
  factors: ["liquidity", "volatility", "sentiment"],
};

function response(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({ ...valid, ...overrides });
}

async function run(candidate: unknown) {
  let settled = 0;
  let blocked: RiskEvaluation | undefined;
  await settleIfApproved(candidate, {
    settle: () => {
      settled += 1;
    },
    blocked: (evaluation) => {
      blocked = evaluation;
    },
  });
  return { settled, blocked };
}

const rejected: [string, string, string][] = [
  ["invalid JSON", "SECRET provider text {", "invalid_json"],
  ["a non-object", "[1]", "invalid_response"],
  ["null", "null", "invalid_response"],
  ["a missing score", response({ risk_score: undefined }), "missing_field"],
  ["a missing decision", response({ decision: undefined }), "missing_field"],
  ["a missing rationale", response({ rationale: undefined }), "missing_field"],
  ["missing factors", response({ factors: undefined }), "missing_field"],
  ["a numeric string", response({ risk_score: "8" }), "invalid_score"],
  ["a score above range", response({ risk_score: 10.1 }), "invalid_score"],
  ["a negative score", response({ risk_score: -1 }), "invalid_score"],
  ["an infinite score", response().replace('"risk_score":8', '"risk_score":1e999'), "invalid_score"],
  ["an unknown decision", response({ decision: "go" }), "invalid_decision"],
  ["a blank rationale", response({ rationale: "  " }), "invalid_explanation"],
  ["non-string factors", response({ factors: [1] }), "invalid_explanation"],
  ["approval below threshold", response({ risk_score: 2 }), "conflicting_decision"],
  ["rejection above threshold", response({ decision: "rejected" }), "conflicting_decision"],
];

for (const [name, text, reason] of rejected) {
  test(`${name} is a failed evaluation that never settles`, async () => {
    const evaluation = parseRiskResponse(text);
    assert.equal(evaluation.status, "failed");
    const { settled, blocked } = await run(evaluation);
    assert.equal(settled, 0);
    assert.equal(blocked?.status === "failed" && blocked.reason, reason);
    assert.doesNotMatch(JSON.stringify(blocked), /SECRET/);
  });
}

test("scores on either side of the threshold", async () => {
  const below = parseRiskResponse(
    response({ risk_score: RISK_THRESHOLD - 0.01, decision: "rejected" }),
  );
  assert.equal((await run(below)).settled, 0);
  assert.match(describeRiskOutcome(below), /score_below_threshold/);

  for (const risk_score of [RISK_THRESHOLD, 10]) {
    assert.equal((await run(parseRiskResponse(response({ risk_score })))).settled, 1);
  }
});

test("a model-supplied threshold is ignored", () => {
  const evaluation = parseRiskResponse(
    response({ risk_score: 2, decision: "rejected", threshold: 1 }),
  );
  assert.equal(evaluation.threshold, RISK_THRESHOLD);
  assert.equal(evaluation.status === "evaluated" && evaluation.decision, "rejected");
});

test("peer results are re-validated before settlement", async () => {
  for (const candidate of [
    undefined,
    {},
    { decision: "approved" },
    { ...valid, risk_score: 2 },
    { ...valid, status: "failed", reason: "SECRET" },
  ]) {
    const { settled, blocked } = await run(candidate);
    assert.equal(settled, 0);
    assert.doesNotMatch(JSON.stringify(blocked), /SECRET/);
  }
});

/* The skill both execution paths call, with the LLM provider mocked. */
async function scoreWith(t: test.TestContext, respond: () => Response) {
  const previousKey = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = "test-key";
  t.after(() => {
    if (previousKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = previousKey;
  });
  t.mock.method(globalThis, "fetch", async () => respond());
  // A caller-supplied threshold must not lower the bar.
  return scoreRisk({ findings: { token: "XLM" }, threshold: 0 });
}

const completion = (content: string) => () =>
  Response.json({ choices: [{ finish_reason: "stop", message: { content } }] });

test("score_risk no longer substitutes a passing score for unparseable output", async (t) => {
  const result = await scoreWith(t, completion("not json"));
  assert.equal(result.status === "failed" && result.reason, "invalid_json");
  assert.equal((await run(result)).settled, 0);
});

test("score_risk turns a provider error into a failed evaluation without its body", async (t) => {
  const result = await scoreWith(t, () => new Response("SECRET body", { status: 500 }));
  assert.equal(result.status === "failed" && result.reason, "provider_error");
  assert.doesNotMatch(JSON.stringify(result), /SECRET/);
});

test("score_risk applies the trusted threshold", async (t) => {
  const result = await scoreWith(t, completion(response({ risk_score: 3, decision: "rejected" })));
  assert.equal(result.threshold, RISK_THRESHOLD);
  assert.equal((await run(result)).settled, 0);
});
