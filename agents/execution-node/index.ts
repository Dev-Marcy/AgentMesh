#!/usr/bin/env tsx
import "dotenv/config";
import { AgentRunner } from "@/agents/shared/runner";
import { isAuthorizedEvaluator } from "@/agents/shared/auth-stellar";
import { StellarTestnetClient } from "@/lib/stellar/client";
import { env } from "@/agents/shared/env";
import { createTraceLogger, TraceRecorder } from "@/lib/tracing/trace";

const AGENT_NAME = "execution-node";
const AXL_PORT = 9005;
const A2A_PORT = 8005;

const runner = new AgentRunner(AGENT_NAME, AXL_PORT, A2A_PORT);
const traceRecorder = new TraceRecorder({ logger: createTraceLogger() });

runner.skill("execute_intent", async (params, fromPeerId) => {
  const taskId = String(params.task_id ?? "unknown");
  const authPeer = String(params.requesting_peer ?? fromPeerId ?? "");

  if (authPeer && !(await isAuthorizedEvaluator(authPeer))) {
    await runner["emit"]({
      taskId,
      type: "stellar.authorized",
      fromAgent: AGENT_NAME,
      layer: "stellar",
      payloadPreview: `Stellar role check FAILED for peer ${authPeer.slice(0, 12)}…`,
    });
    throw new Error("Unauthorized: calling peer is not a Stellar-registered evaluator");
  }

  await runner["emit"]({
    taskId,
    type: "stellar.authorized",
    fromAgent: AGENT_NAME,
    layer: "stellar",
    payloadPreview: "Stellar registry role check PASSED: evaluator",
  });

  if (!params.approved) {
    return { status: "skipped", reason: "risk rejected" };
  }

  runSettlement(taskId, params).catch((error) => {
    console.error("[execution-node] Stellar background execution failed:", error);
  });
  return { status: "accepted", taskId, network: "stellar-testnet" };
});

async function runSettlement(taskId: string, params: Record<string, unknown>) {
  const client = new StellarTestnetClient(
    env.stellarExecutorSecret,
    env.stellarHorizonUrl
  );
  const settlement = traceRecorder.start({
    taskId,
    stage: "settlement",
    agent: AGENT_NAME,
    transport: "axl",
  });

  await runner["emit"]({
    taskId,
    type: "execution.requested",
    fromAgent: AGENT_NAME,
    layer: "stellar",
    payloadPreview: "Submitting XLM payment and audit digest to Stellar Testnet",
  });

  try {
    const result = await client.settleAndRecordAudit({
      taskId,
      destination: env.stellarExecutionDestination,
      amountXlm: env.stellarExecutionAmountXlm,
      participants: ["research-alpha", "risk-sentinel", AGENT_NAME],
      riskScore: params.risk_score as number | undefined,
      riskDecision: "approved",
      outcome: "Agent risk policy approved Stellar Testnet settlement",
    });

    await runner["emit"]({
      taskId,
      type: "execution.confirmed",
      fromAgent: AGENT_NAME,
      layer: "stellar",
      payloadPreview: `tx ${result.txHash.slice(0, 14)}… confirmed in ledger ${result.ledger}`,
      data: {
        operationId: result.operationId,
        txHash: result.txHash,
        ledger: result.ledger,
        feeCharged: result.feeCharged,
        status: "succeeded",
        logs: [
          `payment ${result.amountXlm} XLM`,
          `audit key ${result.auditKey}`,
          `ledger ${result.ledger}`,
        ],
      },
      trace: traceRecorder.succeed(
        settlement.context,
        `settled in ledger ${result.ledger}`
      ),
    });

    await runner["emit"]({
      taskId,
      type: "audit.recorded",
      fromAgent: AGENT_NAME,
      layer: "stellar",
      payloadPreview: `${result.auditKey} recorded with SHA-256 digest`,
      data: { auditKey: result.auditKey, txHash: result.txHash },
    });

    await runner["emit"]({
      taskId,
      type: "task.completed",
      layer: "system",
      payloadPreview: "Stellar Testnet execution pipeline complete",
      data: {
        auditKey: result.auditKey,
        operationId: result.operationId,
        txHash: result.txHash,
        ledger: result.ledger,
      },
    });
  } catch (error) {
    const detail =
      error instanceof Error ? error.message : "Stellar execution failed";
    await runner["emit"]({
      taskId,
      type: "execution.failed",
      fromAgent: AGENT_NAME,
      layer: "stellar",
      payloadPreview: detail,
      trace: traceRecorder.fail(settlement.context, detail),
    });
  }
}

runner.start();
console.log(`[execution-node] Stellar Testnet executor running — AXL :${AXL_PORT}`);
