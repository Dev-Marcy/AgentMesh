import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { AXLClient } from "./client";
import {
  AXLTransportSimulator,
  deterministicSimulatorOptions,
  FIXTURE_LAST_SEEN,
  FIXTURE_PEER_IDS,
  startAXLSimulator,
  type SimulatorOptions,
} from "./simulator";

async function withSimulator(
  t: TestContext,
  options: SimulatorOptions,
  run: (client: AXLClient, simulator: AXLTransportSimulator, handle: Awaited<ReturnType<AXLTransportSimulator["start"]>>) => Promise<void>
): Promise<void> {
  const { simulator, handle } = await startAXLSimulator({
    ...deterministicSimulatorOptions(),
    ...options,
    port: 0,
  });
  t.after(async () => {
    await simulator.stop();
  });
  await run(new AXLClient(handle.port, handle.host), simulator, handle);
}

test("topology returns deterministic fixture peers", async (t) => {
  await withSimulator(t, {}, async (client, _simulator, handle) => {
    const topology = await client.getTopology();
    assert.equal(topology.our_public_key, FIXTURE_PEER_IDS.orchestrator);
    assert.deepEqual(
      topology.peers.map((peer) => peer.public_key),
      [
        FIXTURE_PEER_IDS.research,
        FIXTURE_PEER_IDS.risk,
        FIXTURE_PEER_IDS.execution,
      ]
    );
    assert.ok(topology.peers.every((peer) => peer.last_seen === FIXTURE_LAST_SEEN));
    assert.equal(handle.peers.length, 3);
  });
});

test("send and recv exchange raw messages on the same node", async (t) => {
  await withSimulator(t, { inboxes: {} }, async (client, simulator, handle) => {
    const sent = await client.send(handle.selfPeerId, "fixture payload");
    assert.equal(sent.sentBytes, Buffer.byteLength("fixture payload"));
    assert.deepEqual(simulator.drainInbox(handle.selfPeerId), ["fixture payload"]);

    simulator.deliver(handle.selfPeerId, "inbound fixture");
    const inbound = await client.recv();
    assert.ok(inbound);
    assert.equal(new TextDecoder().decode(inbound.body), "inbound fixture");
    assert.equal(inbound.fromPeerId, FIXTURE_PEER_IDS.research);

    const empty = await client.recv();
    assert.equal(empty, null);
  });
});

test("scripted replies are served without Stellar or model credentials", async (t) => {
  const previousGroq = process.env.GROQ_API_KEY;
  const previousAnthropic = process.env.ANTHROPIC_API_KEY;
  delete process.env.GROQ_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  t.after(() => {
    if (previousGroq === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = previousGroq;
    if (previousAnthropic === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = previousAnthropic;
  });

  await withSimulator(t, {}, async (client) => {
    const research = await client.sendA2A(
      FIXTURE_PEER_IDS.research,
      "analyze_token",
      { task_id: "fixture-01", prompt: "demo", category: "research" }
    );
    assert.deepEqual(research.result, {
      sentiment: "neutral",
      volatility24h: 0.12,
      findings: ["fixture research"],
    });

    const risk = await client.sendA2A(FIXTURE_PEER_IDS.risk, "score_risk", {
      task_id: "fixture-01",
      findings: research.result,
      threshold: 6,
    });
    assert.deepEqual(risk.result, {
      risk_score: 2,
      decision: "approved",
      rationale: "fixture approval",
    });
  });
});

test("scripted replies can delay a response", async (t) => {
  await withSimulator(
    t,
    {
      replies: {
        delay_probe: { result: { ok: true }, delayMs: 120 },
      },
    },
    async (client) => {
      const startedAt = Date.now();
      const response = await client.sendA2A(
        FIXTURE_PEER_IDS.risk,
        "delay_probe",
        {}
      );
      const elapsed = Date.now() - startedAt;
      assert.deepEqual(response.result, { ok: true });
      assert.ok(elapsed >= 100, `expected a delayed reply, got ${elapsed}ms`);
    }
  );
});

test("missing peers fail with a transport error", async (t) => {
  await withSimulator(t, {}, async (client) => {
    const missingPeer = "f".repeat(64);
    await assert.rejects(
      () => client.send(missingPeer, "hello"),
      /AXL send error: 404/
    );
    await assert.rejects(
      () => client.sendA2A(missingPeer, "analyze_token", {}),
      /AXL A2A error 404/
    );
  });
});

test("a simulated disconnect rejects the request", async (t) => {
  await withSimulator(
    t,
    {
      replies: {
        drop_connection: { disconnect: true },
      },
    },
    async (client) => {
      await assert.rejects(() =>
        client.sendA2A(FIXTURE_PEER_IDS.execution, "drop_connection", {}, 2000)
      );
    }
  );
});

test("stop shuts the simulator down without leaving a listener", async () => {
  const { simulator, handle } = await startAXLSimulator({
    ...deterministicSimulatorOptions(),
    port: 0,
  });
  const client = new AXLClient(handle.port, handle.host);
  await client.getTopology();

  await simulator.stop();
  assert.equal(simulator.running, false);
  await assert.rejects(() => client.getTopology());
});
