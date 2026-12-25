import { assertSettlementAllowed } from "./settlement-pause";
import { createHash } from "node:crypto";
import {
  Asset,
  Horizon,
  Keypair,
  Memo,
  Networks,
  Operation,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import { auditEntryNames, sanitizeTaskId, taskAuditNamespace } from "./audit";
import { STELLAR_TESTNET } from "./config";
import {
  createHorizonServer,
  PreflightError,
  preflightSettlement,
} from "./preflight";

export { sanitizeTaskId, taskAuditNamespace };

import { withAccountLock, withDeadline } from "./account-lock";

export type SettlementRequest = {
  taskId: string;
  destination: string;
  amountXlm: string;
  participants: string[];
  riskScore?: number;
  riskDecision: "approved" | "rejected";
  outcome: string;
  shouldSubmit?: () => boolean;
  onSubmissionStarted?: (txHash: string) => void;
};

export type SettlementResult = {
  operationId: string;
  txHash: string;
  ledger: number;
  feeCharged: string;
  auditKey: string;
  sourceAccount: string;
  destinationAccount: string;
  amountXlm: string;
};

/** The Horizon calls a settlement makes. */
export type SettlementServer = Horizon.Server;

/** A transaction is invalid after this long, so an unanswered one can no longer apply. */
const TRANSACTION_TIMEOUT_SECONDS = 60;
/** Longest one Horizon call may hold the account queue. */
export const HORIZON_DEADLINE_MS = 90_000;

export class StellarTestnetClient {
  private readonly server: SettlementServer;
  private readonly deadlineMs: number;
  private readonly signer: Keypair;

  constructor(
    secret: string,
    horizonUrl: string | Horizon.Server = STELLAR_TESTNET.horizonUrl,
    { server, deadlineMs = HORIZON_DEADLINE_MS }: { server?: SettlementServer; deadlineMs?: number } = {}
  ) {
    if (!secret) {
      throw new Error("STELLAR_EXECUTOR_SECRET is required for testnet execution");
    }
    this.signer = Keypair.fromSecret(secret);
    this.server = server ?? (typeof horizonUrl === "string" ? createHorizonServer(horizonUrl) : horizonUrl);
    this.deadlineMs = deadlineMs;
  }

  get publicKey(): string {
    return this.signer.publicKey();
  }

  async settleAndRecordAudit(request: SettlementRequest): Promise<SettlementResult> {
    assertSettlementAllowed();
    // Held from reading the sequence until Horizon answers, so two tasks never
    // build on the same sequence number. Other source accounts do not wait.
    return withAccountLock(this.publicKey, () => this.submitSettlement(request));
  }

  private async submitSettlement(request: SettlementRequest): Promise<SettlementResult> {
    const { report, sourceAccount } = await preflightSettlement(this.server, {
      source: this.publicKey,
      destination: request.destination,
      amountXlm: request.amountXlm,
      taskId: request.taskId,
    });
    if (!report.ok || !report.estimate || !sourceAccount) {
      throw new PreflightError(report);
    }

    const { auditKey, ...entryNames } = auditEntryNames(request.taskId);
    if (Object.values(entryNames).some((name) => Object.hasOwn(sourceAccount.data_attr, name))) {
      throw new Error("Audit entries already exist for this task. Check the previous transaction before retrying.");
    }
    const auditPayload = JSON.stringify({
      taskId: request.taskId,
      participants: request.participants,
      riskScore: request.riskScore,
      riskDecision: request.riskDecision,
      outcome: request.outcome,
      completedAt: new Date().toISOString(),
    });
    const auditDigest = createHash("sha256").update(auditPayload).digest();
    const participantDigest = createHash("sha256")
      .update(request.participants.join(","))
      .digest("hex");

    const transaction = new TransactionBuilder(sourceAccount, {
      fee: String(report.estimate.baseFee),
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.payment({
          destination: request.destination,
          asset: Asset.native(),
          amount: request.amountXlm,
        })
      )
      .addOperation(Operation.manageData({ name: entryNames.digest, value: auditDigest }))
      .addOperation(
        Operation.manageData({
          name: entryNames.risk,
          value: `${request.riskDecision}:${request.riskScore ?? "n/a"}`,
        })
      )
      .addOperation(
        Operation.manageData({
          name: entryNames.agents,
          value: participantDigest,
        })
      )
      .addMemo(Memo.text(`agentmesh:${sanitizeTaskId(request.taskId)}`.slice(0, 28)))
      .setTimeout(TRANSACTION_TIMEOUT_SECONDS)
      .build();

    assertSettlementAllowed();
    transaction.sign(this.signer);
    if (request.shouldSubmit && !request.shouldSubmit()) {
      throw new Error("Stellar submission cancelled before submission");
    }
    const txHash = Buffer.from(transaction.hash()).toString("hex");
    request.onSubmissionStarted?.(txHash);
    // Submitted once. If the answer is lost the outcome is unknown, so it is
    // reported with its hash and never sent again from here.
    const result = await withDeadline(
      this.server.submitTransaction(transaction),
      this.deadlineMs,
      `submitting transaction ${Buffer.from(transaction.hash()).toString("hex")}; check it before retrying`
    );
    if (!result.successful) {
      throw new Error(`Stellar transaction ${result.hash} was not successful`);
    }

    return {
      operationId: auditKey,
      txHash: result.hash,
      ledger: result.ledger,
      feeCharged: transaction.fee,
      auditKey,
      sourceAccount: this.publicKey,
      destinationAccount: request.destination,
      amountXlm: request.amountXlm,
    };
  }

  /**
   * Looks up audit data for a task from Stellar account data.
   *
   * Checks the v1 namespace first.  If no v1 entry is found, falls back to the
   * legacy sanitized key so that receipts written before the fix remain readable.
   * Unrelated account data entries are left untouched in both cases.
   */
  async lookupAuditReceipt(
    accountId: string,
    taskId: string,
  ): Promise<{ namespace: string; legacy: boolean; data: Record<string, string> } | null> {
    const account = await this.server.loadAccount(accountId);
    const raw = account.data_attr as Record<string, string>;
    const decode = (v: string) => Buffer.from(v, "base64").toString("utf8");

    // Try v1 namespace first.
    const v1Prefix = taskAuditNamespace(taskId);
    const v1Entries = Object.entries(raw).filter(([k]) => k.startsWith(`${v1Prefix}.`));
    if (v1Entries.length > 0) {
      return {
        namespace: v1Prefix,
        legacy: false,
        data: Object.fromEntries(v1Entries.map(([k, v]) => [k, decode(v)])),
      };
    }

    // Fall back to the legacy sanitized namespace.
    const legacyPrefix = `audit.${sanitizeTaskId(taskId)}`;
    const legacyEntries = Object.entries(raw).filter(([k]) => k.startsWith(`${legacyPrefix}.`));
    if (legacyEntries.length > 0) {
      return {
        namespace: legacyPrefix,
        legacy: true,
        data: Object.fromEntries(legacyEntries.map(([k, v]) => [k, decode(v)])),
      };
    }

    return null;
  }
}
