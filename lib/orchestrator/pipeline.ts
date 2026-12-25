/**
 * Task pipeline FSM.
 *
 * Primary: AXL mesh (real P2P, requires local AXL nodes)
 * Fallback: direct skill invocation (real LLM + Stellar Testnet, no AXL transport)
 */
import { discoverAgents } from "@/lib/stellar/registry";
import { selectAgentForSkill, type SkillSelectionRejection } from "@/lib/skills/dispatch";
import { AXLClient } from "@/lib/axl/client";
import { appendEvent, getTask } from "@/lib/store/tasks";
import bus from "@/lib/events/bus";
import {
  describeRiskOutcome,
  failedEvaluation,
  readRiskEvaluation,
  settleIfApproved,
  type ApprovedEvaluation,
  type RiskEvaluation,
} from "@/lib/risk/policy";
import { nanoid } from "nanoid";
import type { Agent, CoordinationEvent } from "@/lib/types";
import { validateTokenResearch } from "@/lib/research/findings";

const ORCHESTRATOR_AGENT = "orchestrator";
const ORCHESTRATOR_AXL_PORT = 9002;

import { createStageTracker } from "@/lib/tracing/trace";
const trackStage = createStageTracker();

function emit(event: Omit<CoordinationEvent, "id" | "timestamp">): void {
  const full: CoordinationEvent = {
    ...event,
    trace: trackStage(event),
    id: nanoid(),
    timestamp: new Date().toISOString(),
  };
  appendEvent(full);
  bus.publish(full);
}

/** Put the validated outcome on the timeline and settle only if approved. */
async function applyRiskDecision(
  taskId: string,
  sentinel: Agent,
  risk: RiskEvaluation,
  settle: (approved: ApprovedEvaluation) => Promise<void>,
): Promise<void> {
  emit({
    taskId,
    type: "skill.responded",
    fromAgent: sentinel.name,
    skill: "score_risk",
    layer: "gensyn",
    payloadPreview: describeRiskOutcome(risk),
    data: risk,
  });

  await settleIfApproved(risk, {
    settle,
    blocked: (blocked) => {
      emit({ taskId, type: "execution.failed", fromAgent: sentinel.name, layer: "stellar", payloadPreview: describeRiskOutcome(blocked) });
      // A failed evaluation leaves the task failed; a valid "no" completes it.
      if (blocked.status === "evaluated") {
        emit({ taskId, type: "task.completed", layer: "system", payloadPreview: "Task completed: no-go decision from risk-sentinel" });
      }
    },
  });
}

async function axlAvailable(): Promise<boolean> {
  try {
    const res = await fetch(`http://localhost:${ORCHESTRATOR_AXL_PORT}/topology`, {
      signal: AbortSignal.timeout(1500),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function runTaskPipeline(taskId: string): Promise<void> {
  const record = getTask(taskId);
  if (!record) return;
  const task = record.task;

  /* ── 1. Discover agents via Stellar account data ───────────────────── */
  emit({
    taskId,
    type: "discovery.completed",
    fromAgent: ORCHESTRATOR_AGENT,
    layer: "stellar",
    payloadPreview: "Discovering agents from Stellar Testnet account data…",
  });

  let agents: Agent[];
  try {
    agents = await discoverAgents();
  } catch (err) {
    emit({
      taskId,
      type: "execution.failed",
      fromAgent: ORCHESTRATOR_AGENT,
      layer: "stellar",
      payloadPreview: `Stellar discovery failed: ${err instanceof Error ? err.message : "unknown"}`,
    });
    return;
  }

  const researcherSelection = selectAgentForSkill(agents, "analyze_token");
  const sentinelSelection = selectAgentForSkill(agents, "score_risk");
  const executorSelection = selectAgentForSkill(agents, "execute_intent");

  if (
    !researcherSelection.ok ||
    !sentinelSelection.ok ||
    !executorSelection.ok
  ) {
    const failures: SkillSelectionRejection[] = [
      researcherSelection,
      sentinelSelection,
      executorSelection,
    ].filter((selection): selection is SkillSelectionRejection => !selection.ok);
    const missingCapabilities = [
      ...new Set(failures.flatMap((failure) => failure.missingCapabilities)),
    ];
    emit({
      taskId,
      type: "execution.failed",
      fromAgent: ORCHESTRATOR_AGENT,
      layer: "stellar",
      payloadPreview: `Missing required capabilities: ${missingCapabilities.join(", ") || "none"}`,
      data: {
        reason: failures[0].reason,
        missingCapabilities,
        failures: failures.map((failure) => ({
          skill: failure.skill,
          reason: failure.reason,
          missingCapabilities: failure.missingCapabilities,
          diagnostics: failure.diagnostics,
        })),
      },
    });
    return;
  }

  const researcher = researcherSelection.agent;
  const sentinel = sentinelSelection.agent;
  const executor = executorSelection.agent;

  emit({
    taskId,
    type: "discovery.completed",
    fromAgent: ORCHESTRATOR_AGENT,
    layer: "stellar",
    payloadPreview: `Resolved ${agents.length} agents: ${agents.map((a) => a.name).join(", ")}`,
  });

  const useAXL = researcher.axlPeerId && sentinel.axlPeerId && executor.axlPeerId && await axlAvailable();

  if (useAXL) {
    await runViaAXL(taskId, task, agents, researcher, sentinel, executor);
  } else {
    emit({
      taskId,
      type: "axl.send",
      fromAgent: ORCHESTRATOR_AGENT,
      layer: "gensyn",
      payloadPreview: "AXL mesh unavailable — running skills directly (real LLM + Stellar Testnet)",
    });
    await runDirect(taskId, task, researcher, sentinel, executor);
  }
}

async function runViaAXL(
  taskId: string,
  task: { prompt: string; category: string },
  _agents: Agent[],
  researcher: Agent,
  sentinel: Agent,
  executor: Agent,
): Promise<void> {
  const axl = new AXLClient(ORCHESTRATOR_AXL_PORT);

  /* ── Research ── */
  emit({
    taskId,
    type: "axl.send",
    fromAgent: ORCHESTRATOR_AGENT,
    toAgent: researcher.name,
    toPeerId: researcher.axlPeerId,
    skill: "analyze_token",
    layer: "gensyn",
    payloadPreview: `Dispatching to ${researcher.name} via AXL`,
  });

  let researchResult: Record<string, unknown>;
  try {
    const resp = await axl.sendA2A(researcher.axlPeerId!, "analyze_token", {
      task_id: taskId,
      prompt: task.prompt,
      category: task.category,
    }, 45_000);
    if (resp.error) throw new Error(resp.error.message);
    /* Delegated output is untrusted too: only validated findings may be
       presented on the timeline or forwarded to risk scoring. */
    researchResult = { ...validateTokenResearch(resp.result) };
    emit({
      taskId,
      type: "skill.responded",
      fromAgent: researcher.name,
      skill: "analyze_token",
      layer: "gensyn",
      payloadPreview: `Research complete: sentiment=${researchResult.sentiment ?? "?"}, volatility=${researchResult.volatility24h ?? "?"}`,
      data: researchResult,
    });
  } catch (err) {
    emit({
      taskId,
      type: "execution.failed",
      fromAgent: researcher.name,
      layer: "gensyn",
      payloadPreview: err instanceof Error ? err.message : "research-alpha AXL error: connection failed",
    });
    return;
  }

  /* ── Risk ── */
  emit({
    taskId,
    type: "axl.send",
    fromAgent: ORCHESTRATOR_AGENT,
    toAgent: sentinel.name,
    toPeerId: sentinel.axlPeerId,
    skill: "score_risk",
    layer: "gensyn",
    payloadPreview: `Forwarding findings to ${sentinel.name} for risk scoring`,
  });

  let risk: RiskEvaluation;
  try {
    const resp = await axl.sendA2A(sentinel.axlPeerId!, "score_risk", {
      task_id: taskId,
      findings: researchResult,
    }, 45_000);
    if (resp.error) throw new Error(resp.error.message);
    risk = readRiskEvaluation(resp.result);
  } catch {
    // The peer's error text is untrusted and may carry provider output.
    risk = failedEvaluation("evaluator_unavailable");
  }

  await applyRiskDecision(taskId, sentinel, risk, async (approved) => {
    if (task.category !== "execution-request") {
      emit({ taskId, type: "task.completed", layer: "system", payloadPreview: "Read-only task completed without settlement" });
      return;
    }
    emit({
      taskId,
      type: "axl.send",
      fromAgent: ORCHESTRATOR_AGENT,
      toAgent: executor.name,
      toPeerId: executor.axlPeerId,
      skill: "execute_intent",
      layer: "gensyn",
      payloadPreview: `Risk approved — dispatching to ${executor.name}`,
    });

    try {
      const resp = await axl.sendA2A(executor.axlPeerId!, "execute_intent", {
        task_id: taskId,
        original_prompt: task.prompt,
        risk_score: approved.risk_score,
        risk_rationale: approved.rationale,
        approved: true,
        requesting_peer: sentinel.axlPeerId,
      }, 120_000);
      if (resp.error) throw new Error(resp.error.message);
    } catch (err) {
      emit({
        taskId,
        type: "execution.failed",
        fromAgent: ORCHESTRATOR_AGENT,
        layer: "stellar",
        payloadPreview: err instanceof Error ? err.message : "Execution error",
      });
    }
  });
}

async function runDirect(
  taskId: string,
  task: { prompt: string; category: string },
  researcher: Agent,
  sentinel: Agent,
  executor: Agent,
): Promise<void> {
  const { analyzeToken } = await import("@/agents/research-alpha/skills");
  const { scoreRisk } = await import("@/agents/risk-sentinel/skills");
  const { executeIntent } = await import("@/agents/execution-node/skills");

  /* ── Research ── */
  emit({
    taskId,
    type: "skill.invoked",
    fromAgent: ORCHESTRATOR_AGENT,
    toAgent: researcher.name,
    skill: "analyze_token",
    layer: "gensyn",
    payloadPreview: `Invoking analyze_token on ${researcher.name}`,
  });

  let researchResult: Record<string, unknown>;
  try {
    researchResult = await analyzeToken({ task_id: taskId, prompt: task.prompt, category: task.category }) as Record<string, unknown>;
    emit({
      taskId,
      type: "skill.responded",
      fromAgent: researcher.name,
      skill: "analyze_token",
      layer: "gensyn",
      payloadPreview: `Research complete: sentiment=${researchResult.sentiment ?? "?"}, volatility=${researchResult.volatility24h ?? "?"}`,
      data: researchResult,
    });
  } catch (err) {
    emit({
      taskId,
      type: "execution.failed",
      fromAgent: researcher.name,
      layer: "gensyn",
      payloadPreview: err instanceof Error ? err.message : "research-alpha error: failed",
    });
    return;
  }

  /* ── Risk ── */
  emit({
    taskId,
    type: "skill.invoked",
    fromAgent: ORCHESTRATOR_AGENT,
    toAgent: sentinel.name,
    skill: "score_risk",
    layer: "gensyn",
    payloadPreview: `Forwarding findings to ${sentinel.name} for risk scoring`,
  });

  // scoreRisk reports provider and parsing problems as a failed evaluation.
  const risk = await scoreRisk({ task_id: taskId, findings: researchResult });

  /* ── Execution ── */
  await applyRiskDecision(taskId, sentinel, risk, async (approved) => {
    if (task.category !== "execution-request") {
      emit({ taskId, type: "task.completed", layer: "system", payloadPreview: "Read-only task completed without settlement" });
      return;
    }
    emit({
      taskId,
      type: "skill.invoked",
      fromAgent: ORCHESTRATOR_AGENT,
      toAgent: executor.name,
      skill: "execute_intent",
      layer: "gensyn",
      payloadPreview: `Risk approved (${approved.risk_score}/10) — invoking execute_intent`,
    });

    try {
      await executeIntent({
        task_id: taskId,
        original_prompt: task.prompt,
        risk_score: approved.risk_score,
        risk_rationale: approved.rationale,
        approved: true,
        requesting_peer: sentinel.axlPeerId ?? "direct",
      });
    } catch (err) {
      emit({
        taskId,
        type: "execution.failed",
        fromAgent: executor.name,
        layer: "stellar",
        payloadPreview: err instanceof Error ? err.message : "Execution error",
      });
    }
  });
}
