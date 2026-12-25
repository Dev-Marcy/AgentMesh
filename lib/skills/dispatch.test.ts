import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import test from "node:test";
import { AgentRunner } from "../../agents/shared/runner";
import {
  AnalyzeTokenResultSchema,
  getSkillDefinition,
  SKILL_CATALOGUE,
  SkillRegistrationError,
  type SkillName,
} from "./catalogue";
import { diagnoseAgentSkill, selectAgentForSkill } from "./dispatch";
import {
  AGENT_FIXTURES,
  ANALYZE_TOKEN_INPUT_FIXTURE,
  ANALYZE_TOKEN_RESULT_FIXTURE,
  RESEARCH_ALPHA_FIXTURE,
  RESEARCH_BACKUP_FIXTURE,
  RISK_SENTINEL_FIXTURE,
} from "./fixtures";

test("catalogue preserves existing wire names and result shapes", () => {
  assert.deepEqual(Object.keys(SKILL_CATALOGUE).sort(), [
    "analyze_token",
    "decide_go_no_go",
    "execute_intent",
    "gather_context",
    "score_risk",
  ]);
  assert.equal(getSkillDefinition("analyze_token")?.role, "researcher");
  assert.equal(getSkillDefinition("score_risk")?.role, "evaluator");
  assert.equal(getSkillDefinition("execute_intent")?.role, "executor");
  assert.equal(
    AnalyzeTokenResultSchema.safeParse(ANALYZE_TOKEN_RESULT_FIXTURE).success,
    true
  );
});

test("unknown skills are rejected with a structured reason and diagnostic", () => {
  const selection = selectAgentForSkill(AGENT_FIXTURES, "missing_skill");
  assert.equal(selection.ok, false);
  if (selection.ok) return;
  assert.equal(selection.reason, "unknown_skill");
  assert.deepEqual(selection.missingCapabilities, ["skill:missing_skill"]);
  assert.equal(selection.diagnostics.length, AGENT_FIXTURES.length);
  assert.ok(
    selection.diagnostics.every(
      (diagnostic) => diagnostic.reason === "unknown_skill"
    )
  );
});

test("mismatched roles are rejected and missing capabilities are listed", () => {
  const roleMismatch = selectAgentForSkill(
    [RESEARCH_ALPHA_FIXTURE],
    "score_risk"
  );
  assert.equal(roleMismatch.ok, false);
  if (!roleMismatch.ok) {
    assert.equal(roleMismatch.reason, "role_mismatch");
    assert.ok(roleMismatch.missingCapabilities.includes("role:evaluator"));
    assert.deepEqual(
      roleMismatch.diagnostics[0].missingCapabilities,
      ["role:evaluator", "risk"]
    );
  }

  const missingCapabilityAgent = {
    ...RISK_SENTINEL_FIXTURE,
    name: "analysis-only-evaluator",
    capabilities: ["analysis" as const],
  };
  const missingCapability = selectAgentForSkill(
    [missingCapabilityAgent],
    "score_risk"
  );
  assert.equal(missingCapability.ok, false);
  if (!missingCapability.ok) {
    assert.equal(missingCapability.reason, "missing_capabilities");
    assert.deepEqual(missingCapability.missingCapabilities, ["risk"]);
  }

  const diagnostic = diagnoseAgentSkill(
    { ...RESEARCH_ALPHA_FIXTURE, capabilities: [] },
    "analyze_token"
  );
  assert.equal(diagnostic.eligible, false);
  assert.equal(diagnostic.reason, "missing_capabilities");
  assert.deepEqual(diagnostic.missingCapabilities, ["research"]);
});

test("two compatible agents are both selected as candidates", () => {
  const selection = selectAgentForSkill(
    [RESEARCH_ALPHA_FIXTURE, RISK_SENTINEL_FIXTURE, RESEARCH_BACKUP_FIXTURE],
    "analyze_token"
  );
  assert.equal(selection.ok, true);
  if (!selection.ok) return;
  assert.equal(selection.agent.name, "research-alpha");
  assert.deepEqual(
    selection.candidates.map((agent) => agent.name),
    ["research-alpha", "research-beta"]
  );
});

test("runner registration rejects unknown skills and mismatched roles", () => {
  const runner = new AgentRunner("research-alpha", 9003, 0, "researcher");
  assert.throws(
    () =>
      runner.skill("missing_skill" as SkillName, async () => {
        return null;
      }),
    (error: unknown) => {
      assert.ok(error instanceof SkillRegistrationError);
      assert.equal(error.reason, "unknown_skill");
      assert.deepEqual(error.missingCapabilities, ["skill:missing_skill"]);
      return true;
    }
  );
  assert.throws(
    () =>
      runner.skill("score_risk", async () => {
        return null;
      }),
    (error: unknown) => {
      assert.ok(error instanceof SkillRegistrationError);
      assert.equal(error.reason, "role_mismatch");
      assert.deepEqual(error.missingCapabilities, ["role:evaluator"]);
      return true;
    }
  );
});

test("valid skill round trip through the shared runner", async () => {
  const runner = new AgentRunner("research-alpha", 9003, 0, "researcher");
  let receivedParams: Record<string, unknown> | undefined;
  let receivedPeerId: string | undefined;

  runner.skill("analyze_token", async (params, fromPeerId) => {
    receivedParams = params;
    receivedPeerId = fromPeerId;
    return ANALYZE_TOKEN_RESULT_FIXTURE;
  });

  runner.start();
  const server = runner["server"] as Server;
  try {
    if (!server.listening) await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const response = await fetch(baseUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-from-peer-id": "peer-fixture",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "fixture-request",
        method: "SendMessage",
        params: {
          message: {
            role: "ROLE_USER",
            messageId: "fixture-message",
            parts: [
              {
                text: JSON.stringify({
                  service: "analyze_token",
                  request: {
                    jsonrpc: "2.0",
                    id: "inner-fixture-request",
                    method: "analyze_token",
                    params: ANALYZE_TOKEN_INPUT_FIXTURE,
                  },
                }),
              },
            ],
          },
        },
      }),
    });
    const body = (await response.json()) as {
      result?: unknown;
      error?: { code: number; message: string; data?: Record<string, unknown> };
    };
    assert.equal(response.status, 200);
    assert.equal(body.error, undefined);
    assert.deepEqual(body.result, ANALYZE_TOKEN_RESULT_FIXTURE);
    assert.deepEqual(receivedParams, ANALYZE_TOKEN_INPUT_FIXTURE);
    assert.equal(receivedPeerId, "peer-fixture");

    const unknownResponse = await fetch(baseUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "fixture-unknown",
        method: "missing_skill",
        params: {},
      }),
    });
    const unknownBody = (await unknownResponse.json()) as {
      error?: { code: number; data?: Record<string, unknown> };
    };
    assert.equal(unknownBody.error?.code, -32601);
    assert.equal(unknownBody.error?.data?.reason, "unknown_skill");
    assert.deepEqual(unknownBody.error?.data?.missingCapabilities, [
      "skill:missing_skill",
    ]);

    const invalidResponse = await fetch(baseUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "fixture-invalid",
        method: "analyze_token",
        params: { task_id: "fixture-task" },
      }),
    });
    const invalidBody = (await invalidResponse.json()) as {
      error?: { code: number; data?: Record<string, unknown> };
    };
    assert.equal(invalidBody.error?.code, -32602);
    assert.equal(invalidBody.error?.data?.reason, "invalid_input");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
