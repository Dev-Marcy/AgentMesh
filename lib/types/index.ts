import { z } from "zod";
import { TraceRecordSchema } from "@/lib/tracing/trace";

/* Agent — a Stellar-account identity running its own AXL node. */
export const AgentRoleSchema = z.enum(["researcher", "evaluator", "executor"]);
export type AgentRole = z.infer<typeof AgentRoleSchema>;

export const AgentCapabilitySchema = z.enum([
  "research",
  "analysis",
  "risk",
  "execution",
  "monitoring",
]);
export type AgentCapability = z.infer<typeof AgentCapabilitySchema>;

export const AgentSchema = z.object({
  name: z.string(),
  stellarAccount: z.string().regex(/^G[A-Z2-7]{55}$/),
  description: z.string(),
  role: AgentRoleSchema,
  capabilities: z.array(AgentCapabilitySchema),
  skills: z.array(z.string()),
  axlPeerId: z.string(),
  axlEndpoint: z.string().url(),
  pricePerTaskUsdc: z.number().nonnegative().default(0),
  model: z.string().default("claude-opus-4-7"),
  attestation: z.string().optional(),
  online: z.boolean().default(true),
});
export type Agent = z.infer<typeof AgentSchema>;

export const TaskCategorySchema = z.enum([
  "research",
  "risk-analysis",
  "wallet-monitoring",
  "execution-request",
]);
export type TaskCategory = z.infer<typeof TaskCategorySchema>;

export const TaskStatusSchema = z.enum([
  "submitted",
  "discovering",
  "coordinating",
  "execution-pending",
  "execution-complete",
  "failed",
]);
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

export const TaskSchema = z.object({
  id: z.string(),
  title: z.string().min(4),
  prompt: z.string().min(8),
  category: TaskCategorySchema,
  status: TaskStatusSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
  /** Number of events recorded for the task; increases with every change. */
  revision: z.number().int().positive().optional(),
  participants: z.array(z.string()).default([]),
  riskScore: z.number().min(0).max(10).optional(),
  riskDecision: z.enum(["approved", "rejected"]).optional(),
  executionTxHash: z.string().optional(),
  executionLedger: z.number().optional(),
  auditKey: z.string().optional(),
  finalSummary: z.string().optional(),
  failureReason: z.string().optional(),
  runState: z.enum(["queued", "running", "completed"]).optional(),
  archivedAt: z.string().optional(),
});
export type Task = z.infer<typeof TaskSchema>;

export const TaskCreateInputSchema = z.object({
  title: z.string().min(4).max(120),
  prompt: z.string().min(8).max(2000),
  category: TaskCategorySchema,
});
export type TaskCreateInput = z.infer<typeof TaskCreateInputSchema>;

export const CoordinationEventTypeSchema = z.enum([
  "task.submitted",
  "discovery.completed",
  "axl.send",
  "axl.recv",
  "skill.invoked",
  "skill.responded",
  "stellar.authorized",
  "execution.requested",
  "execution.confirmed",
  "execution.failed",
  "audit.recorded",
  "task.completed",
]);
export type CoordinationEventType = z.infer<typeof CoordinationEventTypeSchema>;

export const CoordinationEventSchema = z.object({
  id: z.string(),
  taskId: z.string(),
  type: CoordinationEventTypeSchema,
  fromAgent: z.string().optional(),
  toAgent: z.string().optional(),
  fromPeerId: z.string().optional(),
  toPeerId: z.string().optional(),
  skill: z.string().optional(),
  payloadPreview: z.string().optional(),
  data: z.record(z.string(), z.unknown()).optional(),
  timestamp: z.string(),
  layer: z.enum(["stellar", "gensyn", "system"]).default("gensyn"),
  trace: TraceRecordSchema.optional(),
});
export type CoordinationEvent = z.infer<typeof CoordinationEventSchema>;

export const ExecutionStatusSchema = z.enum([
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled",
]);
export type ExecutionStatus = z.infer<typeof ExecutionStatusSchema>;

export const ExecutionResultSchema = z.object({
  taskId: z.string(),
  operationId: z.string(),
  status: ExecutionStatusSchema,
  txHash: z.string().optional(),
  ledger: z.number().optional(),
  feeCharged: z.string().optional(),
  auditKey: z.string().optional(),
  sourceAccount: z.string().optional(),
  destinationAccount: z.string().optional(),
  amountXlm: z.string().optional(),
  participants: z.array(z.string()).optional(),
  chain: z.literal("stellar-testnet").default("stellar-testnet"),
  startedAt: z.string(),
  completedAt: z.string().optional(),
  logs: z.array(z.string()).default([]),
  errorMessage: z.string().optional(),
  blockedReason: z.string().optional(),
});
export type ExecutionResult = z.infer<typeof ExecutionResultSchema>;

export const TopologyPeerSchema = z.object({
  peerId: z.string(),
  agentName: z.string().optional(),
  hops: z.number().int().nonnegative(),
  reachable: z.boolean(),
  lastSeen: z.string().optional(),
});
export type TopologyPeer = z.infer<typeof TopologyPeerSchema>;

export const TopologySnapshotSchema = z.object({
  selfPeerId: z.string(),
  peers: z.array(TopologyPeerSchema),
  takenAt: z.string(),
});
export type TopologySnapshot = z.infer<typeof TopologySnapshotSchema>;
