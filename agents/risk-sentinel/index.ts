#!/usr/bin/env tsx
/**
 * risk-sentinel agent process.
 * A2A server on port 8004. AXL node on port 9004.
 *
 * The orchestrator dispatches approved execution once after validating this response.
 */
import { exitOnBadConfig } from "@/lib/config/load-env";
import { AgentRunner } from "@/agents/shared/runner";
import { describeRiskOutcome } from "@/lib/risk/policy";
import { scoreRisk, decideGoNoGo } from "./skills";

const AGENT_NAME = "risk-sentinel";
const AXL_PORT = 9004;
const A2A_PORT = 8004;

exitOnBadConfig(AGENT_NAME, ["discovery", "model", "endpoints"]);
const runner = new AgentRunner(AGENT_NAME, AXL_PORT, A2A_PORT, "evaluator");


runner.skill("score_risk", async (params, fromPeerId) => {
  const taskId = params.task_id as string | undefined;

  await runner["emit"]({
    taskId: taskId ?? "unknown",
    type: "skill.invoked",
    fromAgent: "research-alpha",
    toAgent: AGENT_NAME,
    fromPeerId,
    skill: "score_risk",
    layer: "gensyn",
    payloadPreview: "Evaluating research findings for risk",
  });

  const result = await scoreRisk(params);

  await runner["emit"]({
    taskId: taskId ?? "unknown",
    type: "skill.responded",
    fromAgent: AGENT_NAME,
    skill: "score_risk",
    layer: "gensyn",
    payloadPreview: describeRiskOutcome(result),
  });

  return result;
});

runner.skill("decide_go_no_go", async (params) => {
  return decideGoNoGo(params);
});

runner.start();
console.log(`[risk-sentinel] Running — AXL node expected on :${AXL_PORT}`);
