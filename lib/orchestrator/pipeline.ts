/**
 * Task pipeline FSM.
 *
 * Primary: AXL mesh (real P2P, requires local AXL nodes)
 * Fallback: direct skill invocation (real LLM + Stellar Testnet, no AXL transport)
 */
import { discoverAgents } from "@/lib/stellar/registry";
import { AXLClient } from "@/lib/axl/client";
import { appendEvent, updateTaskFromEvent, getTask } from "@/lib/store/tasks";
import bus from "@/lib/events/bus";
import { nanoid } from "nanoid";
import { createTraceLogger, TraceRecorder, type TraceRecord } from "@/lib/tracing/trace";
import type { Agent, CoordinationEvent } from "@/lib/types";

const ORCHESTRATOR_AGENT = "orchestrator";
const ORCHESTRATOR_AXL_PORT = 9002;

const traceRecorder = new TraceRecorder({ logger: createTraceLogger() });

function emit(event: Omit<CoordinationEvent, "id" | "timestamp">): void {
  const full: CoordinationEvent = {
    ...event,
    id: nanoid(),
    timestamp: new Date().toISOString(),
  };
  appendEvent(full);
  updateTaskFromEvent(full);
  bus.publish(full);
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
  const discovery = traceRecorder.start({
    taskId,
    stage: "discovery",
    agent: ORCHESTRATOR_AGENT,
    transport: "direct",
  });
  emit({
    taskId,
    type: "discovery.completed",
    fromAgent: ORCHESTRATOR_AGENT,
    layer: "stellar",
    payloadPreview: "Discovering agents from Stellar Testnet account data…",
    trace: discovery.record,
  });

  let agents: Agent[];
  try {
    agents = await discoverAgents();
  } catch (err) {
    const detail = err instanceof Error ? err.message : "unknown";
    emit({
      taskId,
      type: "execution.failed",
      fromAgent: ORCHESTRATOR_AGENT,
      layer: "stellar",
      payloadPreview: `Stellar discovery failed: ${detail}`,
      trace: traceRecorder.fail(discovery.context, detail),
    });
    return;
  }

  const researcher = agents.find((a) => a.role === "researcher");
  const sentinel = agents.find((a) => a.role === "evaluator");
  const executor = agents.find((a) => a.role === "executor");

  if (!researcher || !sentinel || !executor) {
    emit({
      taskId,
      type: "execution.failed",
      fromAgent: ORCHESTRATOR_AGENT,
      layer: "stellar",
      payloadPreview: "Missing required agents in the Stellar registry",
      trace: traceRecorder.fail(
        discovery.context,
        "Missing required agents in the Stellar registry"
      ),
    });
    return;
  }

  emit({
    taskId,
    type: "discovery.completed",
    fromAgent: ORCHESTRATOR_AGENT,
    layer: "stellar",
    payloadPreview: `Resolved ${agents.length} agents: ${agents.map((a) => a.name).join(", ")}`,
    trace: traceRecorder.succeed(
      discovery.context,
      `Resolved ${agents.length} agents`
    ),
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
  const research = traceRecorder.start({
    taskId,
    stage: "research",
    agent: researcher.name,
    transport: "axl",
  });
  emit({
    taskId,
    type: "axl.send",
    fromAgent: ORCHESTRATOR_AGENT,
    toAgent: researcher.name,
    toPeerId: researcher.axlPeerId,
    skill: "analyze_token",
    layer: "gensyn",
    payloadPreview: `Dispatching to ${researcher.name} via AXL`,
    trace: research.record,
  });

  let researchResult: Record<string, unknown>;
  try {
    const resp = await axl.sendA2A(researcher.axlPeerId!, "analyze_token", {
      task_id: taskId,
      prompt: task.prompt,
      category: task.category,
    }, 45_000, research.context);
    if (resp.error) throw new Error(resp.error.message);
    researchResult = (resp.result as Record<string, unknown>) ?? {};
    const agentTrace =
      resp.trace?.traceId === research.context.traceId ? resp.trace : undefined;
    emit({
      taskId,
      type: "skill.responded",
      fromAgent: researcher.name,
      skill: "analyze_token",
      layer: "gensyn",
      payloadPreview: `Research complete: sentiment=${researchResult.sentiment ?? "?"}, volatility=${researchResult.volatility24h ?? "?"}`,
      data: researchResult,
      trace: traceRecorder.succeed(
        research.context,
        agentTrace
          ? `analyze_token completed on ${agentTrace.agent ?? researcher.name}`
          : "analyze_token completed"
      ),
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : "connection failed";
    emit({
      taskId,
      type: "execution.failed",
      fromAgent: researcher.name,
      layer: "gensyn",
      payloadPreview: `research-alpha AXL error: ${detail}`,
      trace: traceRecorder.fail(research.context, detail),
    });
    return;
  }

  /* ── Risk ── */
  const risk = traceRecorder.start({
    taskId,
    stage: "risk",
    agent: sentinel.name,
    transport: "axl",
  });
  emit({
    taskId,
    type: "axl.send",
    fromAgent: ORCHESTRATOR_AGENT,
    toAgent: sentinel.name,
    toPeerId: sentinel.axlPeerId,
    skill: "score_risk",
    layer: "gensyn",
    payloadPreview: `Forwarding findings to ${sentinel.name} for risk scoring`,
    trace: risk.record,
  });

  let riskResult: Record<string, unknown>;
  let riskTrace: TraceRecord | undefined;
  try {
    const resp = await axl.sendA2A(sentinel.axlPeerId!, "score_risk", {
      task_id: taskId,
      findings: researchResult,
      threshold: 6.0,
    }, 45_000, risk.context);
    if (resp.error) throw new Error(resp.error.message);
    riskResult = (resp.result as Record<string, unknown>) ?? {};
    const agentTrace =
      resp.trace?.traceId === risk.context.traceId ? resp.trace : undefined;
    const approved = riskResult.decision === "approved";
    const detail = agentTrace
      ? `score_risk completed on ${agentTrace.agent ?? sentinel.name}`
      : "score_risk completed";
    riskTrace = traceRecorder.end(
      risk.context,
      approved ? "succeeded" : "rejected",
      approved ? detail : `${detail} with decision ${riskResult.decision ?? "unknown"}`
    );
    emit({
      taskId,
      type: "skill.responded",
      fromAgent: sentinel.name,
      skill: "score_risk",
      layer: "gensyn",
      payloadPreview: `Risk score: ${riskResult.risk_score ?? "?"}/10 — decision: ${riskResult.decision ?? "?"}`,
      data: riskResult,
      trace: riskTrace,
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : "connection failed";
    emit({
      taskId,
      type: "execution.failed",
      fromAgent: sentinel.name,
      layer: "gensyn",
      payloadPreview: `risk-sentinel AXL error: ${detail}`,
      trace: traceRecorder.fail(risk.context, detail),
    });
    return;
  }

  if (riskResult.decision !== "approved") {
    emit({
      taskId,
      type: "execution.failed",
      fromAgent: sentinel.name,
      layer: "stellar",
      payloadPreview: `Risk rejected (score ${riskResult.risk_score}/10)`,
      trace: riskTrace,
    });
    emit({ taskId, type: "task.completed", layer: "system", payloadPreview: "Task completed: no-go decision" });
    return;
  }

  const execution = traceRecorder.start({
    taskId,
    stage: "execution",
    agent: executor.name,
    transport: "axl",
  });
  emit({
    taskId,
    type: "axl.send",
    fromAgent: ORCHESTRATOR_AGENT,
    toAgent: executor.name,
    toPeerId: executor.axlPeerId,
    skill: "execute_intent",
    layer: "gensyn",
    payloadPreview: `Risk approved — dispatching to ${executor.name}`,
    trace: execution.record,
  });

  try {
    const resp = await axl.sendA2A(executor.axlPeerId!, "execute_intent", {
      task_id: taskId,
      original_prompt: task.prompt,
      risk_score: riskResult.risk_score,
      risk_rationale: riskResult.rationale,
      approved: true,
      requesting_peer: sentinel.axlPeerId,
    }, 120_000, execution.context);
    if (resp.error) throw new Error(resp.error.message);
    emit({
      taskId,
      type: "skill.responded",
      fromAgent: executor.name,
      skill: "execute_intent",
      layer: "gensyn",
      payloadPreview: "execute_intent accepted by execution-node",
      trace: traceRecorder.succeed(execution.context, "execute_intent accepted"),
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : "Execution error";
    emit({
      taskId,
      type: "execution.failed",
      fromAgent: ORCHESTRATOR_AGENT,
      layer: "stellar",
      payloadPreview: detail,
      trace: traceRecorder.fail(execution.context, detail),
    });
  }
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
  const research = traceRecorder.start({
    taskId,
    stage: "research",
    agent: researcher.name,
    transport: "direct",
  });
  emit({
    taskId,
    type: "skill.invoked",
    fromAgent: ORCHESTRATOR_AGENT,
    toAgent: researcher.name,
    skill: "analyze_token",
    layer: "gensyn",
    payloadPreview: `Invoking analyze_token on ${researcher.name}`,
    trace: research.record,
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
      trace: traceRecorder.succeed(research.context, "analyze_token completed"),
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : "failed";
    emit({
      taskId,
      type: "execution.failed",
      fromAgent: researcher.name,
      layer: "gensyn",
      payloadPreview: `research-alpha error: ${detail}`,
      trace: traceRecorder.fail(research.context, detail),
    });
    return;
  }

  /* ── Risk ── */
  const risk = traceRecorder.start({
    taskId,
    stage: "risk",
    agent: sentinel.name,
    transport: "direct",
  });
  emit({
    taskId,
    type: "skill.invoked",
    fromAgent: ORCHESTRATOR_AGENT,
    toAgent: sentinel.name,
    skill: "score_risk",
    layer: "gensyn",
    payloadPreview: `Forwarding findings to ${sentinel.name} for risk scoring`,
    trace: risk.record,
  });

  let riskResult: Record<string, unknown>;
  let riskTrace: TraceRecord | undefined;
  try {
    riskResult = await scoreRisk({ task_id: taskId, findings: researchResult, threshold: 6.0 }) as Record<string, unknown>;
    const approved = riskResult.decision === "approved";
    riskTrace = traceRecorder.end(
      risk.context,
      approved ? "succeeded" : "rejected",
      approved
        ? "score_risk completed"
        : `score_risk completed with decision ${riskResult.decision ?? "unknown"}`
    );
    emit({
      taskId,
      type: "skill.responded",
      fromAgent: sentinel.name,
      skill: "score_risk",
      layer: "gensyn",
      payloadPreview: `Risk score: ${riskResult.risk_score ?? "?"}/10 — decision: ${riskResult.decision ?? "?"}`,
      data: riskResult,
      trace: riskTrace,
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : "failed";
    emit({
      taskId,
      type: "execution.failed",
      fromAgent: sentinel.name,
      layer: "gensyn",
      payloadPreview: `risk-sentinel error: ${detail}`,
      trace: traceRecorder.fail(risk.context, detail),
    });
    return;
  }

  if (riskResult.decision !== "approved") {
    emit({
      taskId,
      type: "execution.failed",
      fromAgent: sentinel.name,
      layer: "stellar",
      payloadPreview: `Risk rejected (score ${riskResult.risk_score}/10 < 6.0 threshold)`,
      trace: riskTrace,
    });
    emit({ taskId, type: "task.completed", layer: "system", payloadPreview: "Task completed: no-go decision from risk-sentinel" });
    return;
  }

  /* ── Execution ── */
  const execution = traceRecorder.start({
    taskId,
    stage: "execution",
    agent: executor.name,
    transport: "direct",
  });
  emit({
    taskId,
    type: "skill.invoked",
    fromAgent: ORCHESTRATOR_AGENT,
    toAgent: executor.name,
    skill: "execute_intent",
    layer: "gensyn",
    payloadPreview: `Risk approved (${riskResult.risk_score}/10) — invoking execute_intent`,
    trace: execution.record,
  });

  try {
    await executeIntent({
      task_id: taskId,
      original_prompt: task.prompt,
      risk_score: riskResult.risk_score,
      risk_rationale: riskResult.rationale,
      approved: true,
      requesting_peer: sentinel.axlPeerId ?? "direct",
    });
    emit({
      taskId,
      type: "skill.responded",
      fromAgent: executor.name,
      skill: "execute_intent",
      layer: "gensyn",
      payloadPreview: "execute_intent completed",
      trace: traceRecorder.succeed(execution.context, "execute_intent completed"),
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : "Execution error";
    emit({
      taskId,
      type: "execution.failed",
      fromAgent: executor.name,
      layer: "stellar",
      payloadPreview: detail,
      trace: traceRecorder.fail(execution.context, detail),
    });
  }
}
