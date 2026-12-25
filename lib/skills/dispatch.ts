/**
 * Capability-based skill dispatch diagnostics and agent selection.
 */
import type { Agent, AgentRole } from "@/lib/types";
import {
  getSkillDefinition,
  type SkillDefinition,
  type SkillName,
  type SkillRejectionReason,
} from "./catalogue";

export type SkillDiagnostic = {
  agentName: string;
  role: AgentRole;
  eligible: boolean;
  reason?: SkillRejectionReason;
  missingCapabilities: string[];
};

export type SkillSelectionSuccess = {
  ok: true;
  skill: SkillName;
  agent: Agent;
  candidates: Agent[];
  definition: SkillDefinition;
};

export type SkillSelectionRejection = {
  ok: false;
  skill: string;
  reason: SkillRejectionReason;
  message: string;
  missingCapabilities: string[];
  diagnostics: SkillDiagnostic[];
};

export type SkillSelection = SkillSelectionSuccess | SkillSelectionRejection;

export function diagnoseAgentSkill(agent: Agent, skill: string): SkillDiagnostic {
  const definition = getSkillDefinition(skill);
  if (!definition) {
    return {
      agentName: agent.name,
      role: agent.role,
      eligible: false,
      reason: "unknown_skill",
      missingCapabilities: [`skill:${skill}`],
    };
  }

  const missing: string[] = [];
  const roleMatches = agent.role === definition.role;
  if (!roleMatches) missing.push(`role:${definition.role}`);
  for (const capability of definition.capabilities) {
    if (!agent.capabilities.includes(capability)) {
      missing.push(capability);
    }
  }

  const reason: SkillRejectionReason | undefined = !roleMatches
    ? "role_mismatch"
    : missing.length > 0
      ? "missing_capabilities"
      : undefined;

  return {
    agentName: agent.name,
    role: agent.role,
    eligible: reason === undefined,
    reason,
    missingCapabilities: missing,
  };
}

export function selectAgentForSkill(
  agents: Agent[],
  skill: string
): SkillSelection {
  const definition = getSkillDefinition(skill);
  const diagnostics = agents.map((agent) => diagnoseAgentSkill(agent, skill));

  if (!definition) {
    return {
      ok: false,
      skill,
      reason: "unknown_skill",
      message: `Unknown skill: ${skill}`,
      missingCapabilities: [`skill:${skill}`],
      diagnostics,
    };
  }

  const eligible = agents.filter((_, index) => diagnostics[index].eligible);
  if (eligible.length > 0) {
    return {
      ok: true,
      skill: definition.name,
      agent: eligible[0],
      candidates: eligible,
      definition,
    };
  }

  const allRoleMismatch =
    diagnostics.length > 0 &&
    diagnostics.every((diagnostic) => diagnostic.reason === "role_mismatch");
  const reason: SkillRejectionReason = allRoleMismatch
    ? "role_mismatch"
    : "missing_capabilities";
  const missingCapabilities = [
    ...new Set(diagnostics.flatMap((diagnostic) => diagnostic.missingCapabilities)),
  ];

  return {
    ok: false,
    skill: definition.name,
    reason,
    message: `No compatible agent for skill ${definition.name} (requires role ${definition.role} and capabilities: ${definition.capabilities.join(", ") || "none"})`,
    missingCapabilities,
    diagnostics,
  };
}
