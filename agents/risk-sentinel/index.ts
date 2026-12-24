#!/usr/bin/env tsx
/**
 * risk-sentinel agent process.
 * A2A server on port 8004. AXL node on port 9004.
 *
 * On approval, forwards the execution intent to execution-node over AXL.
 */
import "dotenv/config";
import { AgentRunner } from "@/agents/shared/runner";
import { AXLClient } from "@/lib/axl/client";
import { discoverAgents } from "@/lib/stellar/registry";
import { deriveTraceContext, type TraceContext } from "@/lib/tracing/trace";
import { scoreRisk, decideGoNoGo } from "./skills";

const AGENT_NAME = "risk-sentinel";
const AXL_PORT = 9004;
const A2A_PORT = 8004;

const runner = new AgentRunner(AGENT_NAME, AXL_PORT, A2A_PORT);
const axl = new AXLClient(AXL_PORT);

runner.skill("score_risk", async (params, fromPeerId, context) => {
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
    payloadPreview: `score:${result.risk_score} decision:${result.decision} threshold:${result.threshold}`,
  });

  /* Forward to execution-node if approved */
  if (taskId && result.decision === "approved") {
    await forwardToExecution(taskId, params, result, context?.trace);
  }

  return result;
});

runner.skill("decide_go_no_go", async (params) => {
  return decideGoNoGo(params);
});

async function forwardToExecution(
  taskId: string,
  originalParams: Record<string, unknown>,
  riskResult: Record<string, unknown>,
  parentTrace?: TraceContext
) {
  try {
    const agents = await discoverAgents();
    const execAgent = agents.find((a) => a.role === "executor");
    const evaluator = agents.find((a) => a.role === "evaluator");
    if (!execAgent?.axlPeerId) {
      console.warn("[risk-sentinel] No executor found — skipping forward");
      return;
    }

    await runner["emit"]({
      taskId,
      type: "axl.send",
      fromAgent: AGENT_NAME,
      toAgent: execAgent.name,
      toPeerId: execAgent.axlPeerId,
      skill: "execute_intent",
      layer: "gensyn",
      payloadPreview: `Approved (score ${riskResult.risk_score}). Forwarding execution intent.`,
    });

    await axl.sendA2A(
      execAgent.axlPeerId,
      "execute_intent",
      {
        task_id: taskId,
        approved: true,
        risk_score: riskResult.risk_score,
        risk_rationale: riskResult.rationale,
        original_prompt: originalParams.prompt ?? originalParams.task_prompt,
        findings: originalParams.findings,
        requesting_peer: evaluator?.axlPeerId,
      },
      undefined,
      parentTrace ? deriveTraceContext(parentTrace, "execution") : undefined
    );
  } catch (err) {
    console.error("[risk-sentinel] forward to execution failed:", err);
  }
}

runner.start();
console.log(`[risk-sentinel] Running — AXL node expected on :${AXL_PORT}`);
