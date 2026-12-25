#!/usr/bin/env tsx
/**
 * research-alpha agent process.
 *
 * Starts an A2A HTTP server on port 8003.
 * The AXL node (node2-research.json, api_port=9003) forwards incoming A2A
 * messages to this server.
 *
 * After processing, it calls risk-sentinel via AXL for risk scoring.
 */
import { exitOnBadConfig } from "@/lib/config/load-env";
import { AgentRunner } from "@/agents/shared/runner";
import { AXLClient } from "@/lib/axl/client";
import { discoverAgents } from "@/lib/stellar/registry";
import { selectAgentForSkill } from "@/lib/skills/dispatch";
import { analyzeToken, gatherContext } from "./skills";

const AGENT_NAME = "research-alpha";
const AXL_PORT = 9003;
const A2A_PORT = 8003;

exitOnBadConfig(AGENT_NAME, ["discovery", "model", "endpoints"]);
const runner = new AgentRunner(AGENT_NAME, AXL_PORT, A2A_PORT, "researcher");
const axl = new AXLClient(AXL_PORT);

/* Shared task context passed between skills when in a multi-step pipeline */
const taskContexts = new Map<string, Record<string, unknown>>();

runner.skill("analyze_token", async (params, fromPeerId) => {
  const taskId = params.task_id as string | undefined;

  await runner["emit"]({
    taskId: taskId ?? "unknown",
    type: "skill.invoked",
    fromAgent: "orchestrator",
    toAgent: AGENT_NAME,
    fromPeerId,
    skill: "analyze_token",
    layer: "gensyn",
    payloadPreview: `Analyzing: ${params.prompt ?? params.token ?? "token opportunity"}`,
  });

  let findings;
  try {
    findings = await analyzeToken(params);
  } catch (err) {
    /* Missing/unusable evidence: report the failure on the timeline and
       stop — never forward placeholder data to risk scoring. Rethrowing
       also returns an A2A error to the delegating orchestrator. */
    await runner["emit"]({
      taskId: taskId ?? "unknown",
      type: "execution.failed",
      fromAgent: AGENT_NAME,
      skill: "analyze_token",
      layer: "gensyn",
      payloadPreview:
        err instanceof Error ? err.message : "Research failed: unknown error",
      data: { error: err instanceof Error ? err.message : "unknown" },
    });
    throw err;
  }

  await runner["emit"]({
    taskId: taskId ?? "unknown",
    type: "skill.responded",
    fromAgent: AGENT_NAME,
    skill: "analyze_token",
    layer: "gensyn",
    payloadPreview: `token:${findings.token} sentiment:${findings.sentiment} volatility:${findings.volatility24h}`,
    data: { ...findings },
  });

  /* Forward to risk-sentinel over AXL */
  if (taskId) {
    taskContexts.set(taskId, { ...params, findings });
    await forwardToRisk(taskId, findings, fromPeerId);
  }

  return findings;
});

runner.skill("gather_context", async (params, fromPeerId) => {
  const taskId = params.task_id as string | undefined;

  await runner["emit"]({
    taskId: taskId ?? "unknown",
    type: "skill.invoked",
    fromAgent: "orchestrator",
    toAgent: AGENT_NAME,
    fromPeerId,
    skill: "gather_context",
    layer: "gensyn",
    payloadPreview: `Gathering context: ${params.prompt ?? "…"}`,
  });

  let context;
  try {
    context = await gatherContext(params);
  } catch (err) {
    await runner["emit"]({
      taskId: taskId ?? "unknown",
      type: "execution.failed",
      fromAgent: AGENT_NAME,
      skill: "gather_context",
      layer: "gensyn",
      payloadPreview:
        err instanceof Error ? err.message : "Research failed: unknown error",
      data: { error: err instanceof Error ? err.message : "unknown" },
    });
    throw err;
  }

  await runner["emit"]({
    taskId: taskId ?? "unknown",
    type: "skill.responded",
    fromAgent: AGENT_NAME,
    skill: "gather_context",
    layer: "gensyn",
    payloadPreview: `topic:${context.topic}`,
    data: { ...context },
  });

  return context;
});

async function forwardToRisk(
  taskId: string,
  findings: Record<string, unknown>,
  fromPeerId?: string
) {
  try {
    const agents = await discoverAgents();
    const selection = selectAgentForSkill(agents, "score_risk");
    if (!selection.ok) {
      console.warn(
        `[research-alpha] ${selection.message} (missing: ${selection.missingCapabilities.join(", ") || "none"}) — skipping forward`
      );
      return;
    }
    const riskAgent = selection.agent;
    if (!riskAgent.axlPeerId) {
      console.warn("[research-alpha] No risk agent found — skipping forward");
      return;
    }

    await runner["emit"]({
      taskId,
      type: "axl.send",
      fromAgent: AGENT_NAME,
      toAgent: riskAgent.name,
      fromPeerId,
      toPeerId: riskAgent.axlPeerId,
      skill: "score_risk",
      layer: "gensyn",
      payloadPreview: "Forwarding research findings for risk scoring",
    });

    await axl.sendA2A(riskAgent.axlPeerId, "score_risk", {
      task_id: taskId,
      findings,
    });
  } catch (err) {
    console.error("[research-alpha] forward to risk failed:", err);
  }
}

runner.start();
console.log(`[research-alpha] Running — AXL node expected on :${AXL_PORT}`);
