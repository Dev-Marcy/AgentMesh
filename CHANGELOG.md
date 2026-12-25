# Changelog

All notable AgentMesh changes are documented here. The project uses semantic
versioning for repository releases while it remains experimental.

## [Unreleased]

### Added

- `GET /ready` and `pnpm stack:doctor`, which report provider, settlement,
  Testnet, agent-discovery, and optional AXL readiness. `/health` remains a
  dependency-free liveness check.
- `GET /api/agents` reports a discovery status and per-account outcomes next to
  `agents`, and can re-read one configured account with `?account=G...`.
- The agent directory lists accounts that failed to load and can retry them
  without affecting loaded agents.

### Changed

- The agent directory shows demo identities only when no accounts are
  configured, and labels them. It previously showed them for any failure.
- Each registry account lookup is limited to five seconds.
- Open tabs notify each other when a task is created or changes, using only the
  task ID and a new `revision` field. Polling remains the fallback.

### Fixed

- A failed or out-of-order refresh no longer clears or rolls back the task list.
- Hidden task tabs stop polling and refresh as soon as they are visible again.
- `Idempotency-Key` support for task submission across the dashboard, Next.js
  proxy, and Express API. Identical retries return the original task and changed
  payloads return `409`. Keys are held in memory and clear on restart.
- Read-only settlement verifier with per-check results in the task execution panel.
- Read-only audit history browser that groups executor `manageData` writes by
  transaction and audit namespace, with audit-key filtering and pagination.
- `STELLAR_EXECUTOR_ACCOUNT` for the public executor address used by the audit view.
- Unit coverage for the verifier and audit adapter using deterministic Horizon fixtures.
- Read-only settlement preflight, shared by the execution path and the
  `pnpm stellar:preflight` operator command. Insufficient funds, malformed
  amounts, and missing accounts now fail before signing.
- Read-only deployment smoke CLI (`pnpm smoke:deployment`) probing the
  public web routes, proxied task/topology APIs, optional backend health
  and an optional existing task's event stream, each reported separately
  with bounded timeouts and distinct hanging/malformed/misrouted/suspended
  failures. No task creation, payments or provider calls; an opt-in
  post-deployment job is documented in the README.

### Fixed

- Research model output is now runtime-validated for both research
  skills; missing or unusable evidence reports an actionable research
  failure and stops risk scoring and execution instead of substituting
  placeholder market data. Valid findings are shown on the task timeline.
- Task event streams emit stable SSE ids, forward `Last-Event-ID`
  through the Next proxy, and resume strictly after the last seen event
  (unknown ids safely replay history; the timeline reconciles by event
  id without duplicates). Disconnects release heartbeat/listener state.

## [0.1.0] - 2026-12-13

First public Testnet reference release.

### Added

- Research, risk-evaluation, and execution agent pipeline.
- Horizon-backed Stellar agent discovery.
- Atomic Testnet settlement containing one XLM payment and three audit entries.
- Public smoke-test transaction and verification runbook.
- Optional four-node Gensyn AXL transport demonstration.
- Maintainer, contribution, security, provenance, and release documentation.
- GitHub CI for application checks, dependency audit, and AXL Go tests.
- Dependabot, CODEOWNERS, issue forms, and pull-request checklist.
- Unit coverage for audit-key task identifier normalization.

### Security

- Updated vulnerable production dependencies and pinned safe transitives.
- Reduced the production dependency audit from 66 advisories to zero known
  advisories at release time.
- Enabled private vulnerability reporting.
- Documented the Testnet-only, unaudited, non-custodial security boundary.

### Known limitations

- Task and event state is in memory and clears on restart.
- Execution idempotency and replay protection require additional hardening.
- Model research and risk judgments are not independently proven by the ledger.
- The project has no production users, Mainnet support, or security audit.
- The vendored AXL snapshot has a separate and unresolved upstream licensing
  boundary; see `THIRD_PARTY_NOTICES.md`.

[0.1.0]: https://github.com/gurcankrgg/AgentMesh/releases/tag/v0.1.0
