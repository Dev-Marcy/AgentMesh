import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MOCK_AGENTS } from "@/lib/mock/seed";
import type { RegistryDiscovery } from "@/lib/stellar/discovery";
import { AgentDirectory } from "./agent-directory";

const [healthy, missing] = MOCK_AGENTS;
const render = (initial: RegistryDiscovery) =>
  renderToStaticMarkup(<AgentDirectory initial={initial} />);

test("partial discovery shows healthy cards and retryable failed identities", () => {
  const html = render({
    agents: [healthy],
    discovery: {
      status: "partial",
      outcomes: [
        { position: 1, stellarAccount: healthy.stellarAccount, status: "resolved" },
        { position: 2, stellarAccount: missing.stellarAccount, status: "failed", reason: "timeout" },
        { position: 3, stellarAccount: null, status: "failed", reason: "invalid_account" },
      ],
    },
  });
  assert.match(html, /1\/3 accounts loaded/);
  assert.ok(html.includes(healthy.name));
  assert.ok(!html.includes(missing.name), "demo details must not fill in for a failure");
  assert.ok(html.includes(`aria-label="Retry ${missing.stellarAccount}"`));
  assert.match(html, /Configured entry 3/);
  assert.equal(html.match(/<button/g)?.length, 1, "an invalid entry cannot be retried");
});

test("a complete outage shows failures and no agents", () => {
  const html = render({
    agents: [],
    discovery: {
      status: "failed",
      outcomes: [healthy, missing].map(({ stellarAccount }, index) => ({
        position: index + 1,
        stellarAccount,
        status: "failed" as const,
        reason: "unavailable" as const,
      })),
    },
  });
  assert.match(html, /No configured agent could be loaded/);
  assert.match(html, /Retry all/);
  assert.ok(!html.includes(healthy.name));
  assert.doesNotMatch(html, /Demo identities|Stellar-sourced/);
});

test("demo identities are labeled as such", () => {
  const html = render({ agents: MOCK_AGENTS, discovery: { status: "demo", outcomes: [] } });
  assert.match(html, /Demo identities/);
  assert.doesNotMatch(html, /Stellar-sourced|accounts loaded|<button/);
});
