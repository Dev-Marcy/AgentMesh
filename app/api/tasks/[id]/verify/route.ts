import { NextResponse } from "next/server";
import { BACKEND_URL } from "@/lib/backend";
import { HorizonReceiptSource, verifySettlement, type RecordedSettlement } from "@/lib/stellar/verify";
import { configuredExecutorAccount } from "@/lib/stellar/config";
import type { ExecutionResult, Task } from "@/lib/types";

export const dynamic = "force-dynamic";

type TaskRecord = {
  task?: Task;
  execution?: ExecutionResult | null;
};

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;

  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) {
    return NextResponse.json({ error: "invalid_task_id" }, { status: 400 });
  }
  let record: TaskRecord;
  try {
    const response = await fetch(`${BACKEND_URL}/tasks/${id}`, { cache: "no-store" });
    if (response.status === 404) {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    if (!response.ok) {
      return NextResponse.json(
        { error: "The AgentMesh backend could not load this task." },
        { status: 502 }
      );
    }
    record = (await response.json()) as TaskRecord;
  } catch (error) {
    console.error("[verify] Could not reach backend", error);
    return NextResponse.json(
      { error: "The AgentMesh backend is unavailable." },
      { status: 503 }
    );
  }

  const task = record.task;
  const execution = record.execution ?? null;
  const settlement: RecordedSettlement = {
    taskId: id,
    txHash: execution?.txHash ?? task?.executionTxHash ?? "",
    ledger: execution?.ledger ?? task?.executionLedger ?? null,
    auditKey: task?.auditKey ?? execution?.auditKey ?? null,
    sourceAccount: execution?.sourceAccount ?? configuredExecutorAccount(),
    destinationAccount:
      execution?.destinationAccount ?? process.env.STELLAR_EXECUTION_DESTINATION ?? null,
    amountXlm: execution?.amountXlm ?? process.env.STELLAR_EXECUTION_AMOUNT_XLM ?? null,
    riskDecision: task?.riskDecision ?? null,
  };

  const verification = await verifySettlement(settlement, new HorizonReceiptSource());
  return NextResponse.json({ verification }, { headers: { "Cache-Control": "no-store" } });
}
