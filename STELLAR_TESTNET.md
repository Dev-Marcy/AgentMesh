# Stellar Testnet runbook

AgentMesh was rebuilt for **Stellar Meridian 2026**.

## Bootstrap

```bash
pnpm stellar:bootstrap
```

This creates and Friendbot-funds an orchestrator plus three agent accounts, writes each agent&apos;s `manageData` registry, and saves testnet-only secrets in ignored `.env.local`.

## Verify identities

```bash
pnpm stellar:verify
```

The verifier loads every account in `STELLAR_AGENT_ACCOUNTS` through Horizon and confirms that:

- all three accounts are distinct and resolve on Stellar Testnet,
- each account's registry carries `agent.name` and `agent.role`,
- each `(name, role)` pair matches the expected bootstrap registry
  (`research-alpha`/`researcher`, `risk-sentinel`/evaluator`,
  `execution-node`/`executor`, overridable with `STELLAR_EXPECTED_AGENTS`
  as `name:role,name:role,...`).

Every check is collected in a single run, so all failures are reported at
once instead of stopping at the first one. No secret values are printed and
no transactions are submitted -- only read-only Horizon lookups are used.

### Human-readable mode (default)

```bash
pnpm stellar:verify
```

Prints one line per account plus a summary:

```
Stellar Testnet identity verification (https://horizon-testnet.stellar.org)
  [OK] G... — research-alpha / researcher
  [OK] G... — risk-sentinel / evaluator
  [OK] G... — execution-node / executor
All AgentMesh identities resolve on Stellar Testnet.
```

### Machine-readable mode

```bash
pnpm stellar:verify --json
```

Prints a JSON report to stdout with `ok`, `problemCount`, per-account
results, and top-level errors:

```json
{
  "ok": true,
  "problemCount": 0,
  "accounts": [
    { "accountId": "G...", "ok": true, "name": "research-alpha", "role": "researcher", "errors": [] }
  ],
  "errors": []
}
```

The exit code is `0` when every check passes, and equals the number of
problems found otherwise (useful for CI gating).

## Preflight a settlement

```bash
pnpm stellar:preflight
```

This reports whether the executor can cover the payment, the audit entries, and the fee. It only reads from Horizon: nothing is signed or submitted. The execution path runs the same check before signing every settlement.

The defaults come from `.env.local`. Override them with `--source`, `--destination`, `--amount`, and `--task-id`. With `--source G...`, no secret seed is needed. Add `--json` for a report with amounts in stroops. The command exits with status 1 when a check fails.

```text
available = balance - selling liabilities
            - (2 + subentries + sponsoring - sponsored) * base reserve
required  = payment + new audit entries * base reserve + 4 * base fee
```

The settlement passes when `available >= required`.

| Failure code | Meaning |
| --- | --- |
| `invalid_source`, `invalid_destination` | Not a valid `G...` address |
| `invalid_amount` | Not a positive decimal with at most seven fractional digits, or too large |
| `source_not_found`, `destination_not_found` | The account is not funded on Testnet |
| `insufficient_funds` | `available` is less than `required` |
| `subentry_limit` | The new entries would exceed 1,000 subentries on the executor |
| `wrong_network` | Horizon does not report the Testnet passphrase |
| `horizon_unavailable` | Horizon failed, timed out after 15 seconds, or returned unexpected data |

Assumptions:

- The base reserve comes from the latest ledger, and the fee from the last ledger's base fee. The settlement is signed with that same fee. During surge pricing the network can still reject it as too low.
- Audit entries that already exist are overwritten and need no new reserve. Without `--task-id`, the command assumes all three are new.
- The executor pays for its own new entries; the transaction does not use sponsorship.
- A payment from the executor to itself moves no XLM, so only the fee and reserve count.
- The estimate is a snapshot, not a reservation. Another transaction can change the balance or sequence number before submission. Signer weights and thresholds are not checked.

## Verify an execution

After a task reaches `execution-complete`, open its transaction hash at:

```text
https://stellar.expert/explorer/testnet/tx/<transaction-hash>
```

The transaction contains the native payment plus the `audit.<task-id>.*` account data operations.

Verified Meridian smoke transaction:

```text
3892b4b5cc4f08d7c093a61ee5411e0712a3ea3a8725ba40ad85d78c7e2eb063
ledger 5973063 · 1 payment · 3 manageData operations
```

## Inspect Testnet wallet activity

The `/monitoring` page reads public Stellar Testnet account payments and effects
through `app/api/monitoring`. The adapter validates the `G...` public key,
paginates Horizon with cursors, normalizes direction, counterparty, exact amount
and asset issuer, and keeps unknown record types in the raw payload. These reads
are read-only and never use `STELLAR_EXECUTOR_SECRET`; explicit mainnet Horizon
URLs are rejected.

## Verify a settlement in the app

Open the completed task and choose **Verify settlement** in the execution panel. The
read-only verifier compares the Horizon transaction and operations with the recorded
receipt and lists each check: source, destination, exact XLM amount, ledger, the three
audit entries, and the task memo. It reports `verified`, `mismatched`, `pending`, or
`unavailable` and never asks for a secret key.

## Browse audit history

`/audit` lists AgentMesh `manageData` writes for the executor account, grouped by
transaction and audit namespace. Set `STELLAR_EXECUTOR_ACCOUNT` to the executor public
G-address. The browser pages through Horizon operations, filters by audit key, and
labels incomplete receipts, deleted entries, and unrecognized data names.

## Reset disposable testnet identities

Move the ignored `.env.local` out of the project, then run the bootstrap command again. Do not reuse any of these seeds on mainnet.

## Concurrent settlements

Settlements from one source account are queued inside a backend process, from
reading the sequence number until Horizon answers. Different source accounts
run side by side. Processes do not share the queue: run one signer per account.
A submission Horizon never answers is not retried; its hash is in the error, and
it cannot apply after its 60-second time bound.
