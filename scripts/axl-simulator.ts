#!/usr/bin/env tsx
/**
 * One-command AXL simulator demo.
 *
 * Starts the local transport simulator on an ephemeral port, exercises the
 * topology, send, receive and A2A endpoints with the real AXLClient, then shuts
 * down. Pass --keep-alive (or AXL_SIMULATOR_KEEP_ALIVE=1) to leave it running
 * for manual multi-agent development.
 */
import { AXLClient } from "@/lib/axl/client";
import {
  deterministicSimulatorOptions,
  FIXTURE_PEER_IDS,
  startAXLSimulator,
} from "@/lib/axl/simulator";

async function main(): Promise<void> {
  const keepAlive =
    process.argv.includes("--keep-alive") ||
    process.env.AXL_SIMULATOR_KEEP_ALIVE === "1";
  const requestedPort = Number.parseInt(
    process.env.AXL_SIMULATOR_PORT ?? "0",
    10
  );

  const { simulator, handle } = await startAXLSimulator(
    deterministicSimulatorOptions({ port: Number.isFinite(requestedPort) ? requestedPort : 0 })
  );
  const client = new AXLClient(handle.port, handle.host);

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`\n[axl-simulator] stopping (${signal})`);
    await simulator.stop();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  console.log(`[axl-simulator] listening on ${handle.url}`);
  console.log(`[axl-simulator] self peer ${handle.selfPeerId.slice(0, 12)}…`);

  const topology = await client.getTopology();
  console.log(
    `[axl-simulator] topology: ${topology.peers.length} fixture peers`
  );

  const fixtureInbound = await client.recv();
  if (fixtureInbound) {
    console.log(
      `[axl-simulator] recv from ${fixtureInbound.fromPeerId.slice(0, 12)}…: ` +
        new TextDecoder().decode(fixtureInbound.body)
    );
  }

  await client.send(handle.selfPeerId, "demo roundtrip");
  const roundtrip = await client.recv();
  console.log(
    `[axl-simulator] roundtrip: ${roundtrip ? new TextDecoder().decode(roundtrip.body) : "empty"}`
  );

  const research = await client.sendA2A(
    FIXTURE_PEER_IDS.research,
    "analyze_token",
    { task_id: "demo-01", prompt: "simulator demo", category: "research" }
  );
  console.log("[axl-simulator] analyze_token →", research.result);

  const risk = await client.sendA2A(FIXTURE_PEER_IDS.risk, "score_risk", {
    task_id: "demo-01",
    findings: research.result,
    threshold: 6,
  });
  console.log("[axl-simulator] score_risk →", risk.result);

  if (keepAlive) {
    console.log("[axl-simulator] keep-alive enabled; press Ctrl+C to stop");
    await new Promise<void>(() => {
      /* keep the process alive until a signal arrives */
    });
  }

  await simulator.stop();
  console.log("[axl-simulator] stopped");
}

main().catch((error) => {
  console.error("[axl-simulator] failed:", error);
  process.exitCode = 1;
});
