# AgentMesh architecture

## Built for Stellar Meridian 2026

AgentMesh uses Stellar Testnet for agent identity, policy, payment, and audit. Gensyn AXL remains the encrypted transport between independent agents.

## Runtime topology

```text
browser
  └─ Next.js / Express orchestrator
      ├─ Horizon: resolve Stellar agent accounts
      ├─ research-alpha: analyze_token
      ├─ risk-sentinel: score_risk
      └─ execution-node: sign and submit Stellar transaction

AXL node 1 :9002  orchestrator
AXL node 2 :9003  research-alpha  → A2A :8003
AXL node 3 :9004  risk-sentinel   → A2A :8004
AXL node 4 :9005  execution-node  → A2A :8005
```

Each AXL node has an independent ed25519 identity. The Stellar identity is a separate G-address linked to that peer through the account&apos;s `axl.peer_id` data entry.

## Stellar identity and discovery

`STELLAR_AGENT_ACCOUNTS` lists the known testnet G-addresses. The registry loads each account from Horizon and decodes its base64 account data entries. Agent selection uses the resulting role and capability fields; UI labels and AXL routing use `agent.name` and `axl.peer_id`.

The executor authorizes the upstream peer by resolving the peer ID back to a Stellar account and requiring `agent.role = evaluator`. Updating that account data entry changes the live policy without redeploying the application.

## Atomic execution and audit

An approved execution creates one classic Stellar transaction with four operations:

1. native XLM payment to `STELLAR_EXECUTION_DESTINATION`;
2. `manageData` entry containing the raw 32-byte SHA-256 audit digest;
3. `manageData` entry containing the risk decision and score;
4. `manageData` entry containing a SHA-256 digest of the participant list.

The memo is `agentmesh:<task-id>`. The audit payload hashes the task ID, participants, risk score, decision, outcome, and completion timestamp.

Because payment and audit operations share one envelope, Stellar&apos;s transaction atomicity guarantees that either all operations commit or none do.

## Task tracing

Every pipeline stage writes a structured trace record through
`lib/tracing/trace.ts`: `taskId`, `stage` (`discovery`, `research`, `risk`,
`execution`, `settlement`), `attempt`, `elapsedMs`, `outcome`, and optional
agent and transport fields.

Direct skill calls measure each stage locally. AXL calls carry a `trace` context
inside the A2A request envelope, and the delegated agent returns the completed
record in the response envelope; skill inputs are unchanged. The task detail
view builds a per-task duration breakdown from the trace records attached to
coordination events, so a retried, failed, or unfinished stage (a start without
an end) is visible instead of being buried in logs.

Trace records and JSON log lines pass through `sanitizeTraceRecord` and
`redactText`, which drop prompts, provider bodies, keys and account secrets.

## Security boundaries

- Secret seeds are server-side only and excluded by `.gitignore`.
- Bootstrap writes `.env.local` with filesystem mode `0600` and does not print secrets.
- Every execution explicitly uses `Networks.TESTNET`.
- Public keys are validated with Stellar StrKey before transaction construction.
- Horizon provides sequence numbers and fee data immediately before signing.
- Mainnet is intentionally unsupported by the current client.

## Failure behavior

- Missing agent accounts stop discovery with a visible event.
- A non-evaluator peer cannot invoke execution.
- Missing or invalid signing configuration fails before submission.
- Horizon rejection produces an `execution.failed` event.
- A rejected risk decision completes without a payment transaction.

## Deployment

Vercel hosts the Next.js UI and proxies task requests and live events to the Express service on Render. Set the Vercel Production variable `BACKEND_URL` to the Render service's base URL and redeploy Vercel when that URL changes.

Render needs `STELLAR_AGENT_ACCOUNTS`, `STELLAR_EXECUTOR_SECRET`, `STELLAR_EXECUTION_DESTINATION`, and either `GROQ_API_KEY` or `ANTHROPIC_API_KEY`. Keep the executor seed and LLM key in Render's environment settings. The [Render Blueprint](./render.yaml) installs the dependencies needed by `pnpm server:start` and checks `/health`.

Check `/health` directly on Render before testing the dashboard. A healthy response is HTTP 200 with `"ok": true`. If Render returns `Service Suspended`, check the service's status and suspension reason in the [Render Dashboard](https://dashboard.render.com/).

Built for **Stellar Meridian 2026**.
