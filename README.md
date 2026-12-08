# Ordra

An enforcement gateway for AI agents on **Concordium testnet**. It sits in front of an API, checks the calling agent's
"Verified by Concordium" badge against the CIS-8004 Agent Registry, applies a policy, and allows or denies the call. Every decision
is written to a hash-chained audit log.

**Live (testnet):** https://ordra.adewaleagboola444.workers.dev — open it on any device and tap a preset agent.
**Try it yourself:** [docs/TRY-IT.md](docs/TRY-IT.md) · **Plan for going live:** [docs/GOING-LIVE.md](docs/GOING-LIVE.md) ·
**Submission summary:** [docs/SUBMISSION.md](docs/SUBMISSION.md)

Status: one protected demo endpoint and one paid endpoint (`/paid`, x402, testnet CCD; settled on production, see below). Built for the Concordium Trusted Agents
Hackathon (Encode Club, Dec 2026).

## How it works

```
agent --GET /protected, X-Agent-Token: <badge token address>--> Ordra Worker
   Ordra --check_badge(id, network:"testnet")--> Concordium Agent Registry MCP (hosted)
   Ordra: policy -> allow (200) | deny (401/403/503 + reason code)
   Ordra --> audit record (hash-chained, Durable Object)
```

## Endpoints

| Route | What it does |
|---|---|
| `GET /protected` | Demo resource. Send `X-Agent-Token: <CIS-2 token address of the agent's badge>`. |
| `GET /audit?limit=20` | Most recent audit records, newest first (1 to 100). **Unauthenticated** in slice 1. |
| `GET /audit/verify` | Re-walks the audit hash chain: 200 `{ok:true, head_hash}`, or 409 with the first broken link. |
| `GET /` | Try page: preset agents, calls `/protected`, shows the audit log and chain check. |
| `GET /pin/` | Owner tool: re-pin an agent's card URI and hash from a phone wallet. |
| `GET /paid` | x402 (testnet CCD). Badge check, then a payment that must come from the agent's own registry wallet. See below. |
| `GET /paid/status` | Is the payment facilitator online? Used by the try page. Not audited. |

```
curl -H 'X-Agent-Token: JyP9X5PpNatg3zfjCcn3S' http://localhost:8787/protected
```

## Policy (version `2026-12-07.2`)

Allow only if every check passes. Otherwise deny with the **first** failing root cause, in this order:

| # | Reason code | When | HTTP |
|---|---|---|---|
| 0 | `invalid_token` | header missing or not a base58 token address (checked before any registry call) | 401 |
| 1 | `untrusted_registry` | badge is not on the configured network + CIS-8004 contract (`testnet`, `12802,0`) | 403 |
| 2 | `not_found` | no agent record for this token (only when the registry says exactly that) | 403 |
| 3 | `revoked` | agent is not Active | 403 |
| 4 | `card_missing` | no agent card URL on chain | 403 |
| 5 | `card_unreachable` | card could not be fetched. Host down/timeout: retried once, then **retryable** (503 + Retry-After). Card URL 4xx: not retryable (403). | 503/403 |
| 6 | `hash_mismatch` | card was fetched and its SHA-256 differs from the on-chain hash | 403 |
| 7 | `badge_missing` | card carries no Concordium badge | 403 |
| 8 | `badge_invalid` | badge present but fails other checks (e.g. names a different agent's token) | 403 |
| - | `registry_unavailable` | registry unreachable, timeout, HTTP error, 429; or the registry answered but couldn't reach its own chain node (retried once) | 503 |
| - | `registry_malformed` | response failed schema validation, tool error, or answered about another token | 503 |
| - | `audit_unavailable` | the decision could not be written to the audit log | 503 |

**Fail closed:** anything unexpected is a deny. `untrusted_registry` exists because the registry's `check_badge`
resolves the network from the token itself and ignores `network:"testnet"`. Without this check, a mainnet agent would pass
on a testnet gateway. See [docs/FINDINGS.md](docs/FINDINGS.md) §5a.

**What "verified" means here:** the badge proves the agent is registered, Active, owned by a Concordium account, and that
its card matches the hash committed on chain. It does **not** prove anything about who the owner is (no identity attributes).
The registry has no tool for that. See FINDINGS §5b.

## Caching and rate limits

Registry results are cached in memory per Worker isolate: 60 s for normal results, at most 5 s for failures and
`card_unreachable`. The cache is not shared across isolates or locations.

## Audit records

One JSON record per decision: `id`, `timestamp`, `token_address`, `decision`, `reason`, `retryable`, `detail`,
`policy_version`, `trust` (network + contract), `request`, and `registry` (`source` live/cache/none, `attempts`,
`fetched_at`, `outcome`, and the **full parsed `check_badge` result including every issue**). Stored in a hash-chained,
SQLite-backed Durable Object (`AUDIT_CHAIN`). Each entry's hash = sha256(`seq`, previous hash, exact record text), so editing
or deleting an entry other than the newest breaks the chain at that point. `GET /audit/verify` walks the chain and returns
`{ok:true,length,head_hash}` (200) or the first break (409). `/audit` records carry `chain:{seq,prev_hash,hash}`.
Fallbacks if the DO is not bound: the `AUDIT` KV namespace (no chain, `/audit/verify` returns 501), then in-memory.

**What the chain does not protect against:** anyone who can rewrite the whole Durable Object can rebuild a valid chain, and
dropping the newest entries is invisible unless you kept an earlier `head_hash` elsewhere (a test pins this limit). It is
tamper-evidence against partial edits, not an immutable log.

## Run it

```
npm install
npm test          # offline, no network
npm run typecheck
npm run build     # wrangler bundle, dry run, no deploy
npm run dev       # local Worker on :8787 (needs outbound access to agent-registry-mcp.concordium.com)
npm run probe -- --fixtures   # re-record registry fixtures (live network)
```

No secrets are needed. Config is in `wrangler.toml` `[vars]`; see `.dev.vars.example` for overrides.

## Deploy (Cloudflare Workers Builds, Git integration)

| Setting | Value |
|---|---|
| Worker name | `ordra` (must match `name` in `wrangler.toml`) |
| Production branch | `slice-1` until merged, then `main` (Settings → Build → Branch control) |
| Build command | `npm test` (a failing test blocks the deploy) |
| Deploy command | `npx wrangler deploy` |
| Root directory / Path | empty (repo root) |
| Variables | none; everything is in `wrangler.toml` `[vars]` |

Audit KV namespace: `ordra-audit` (`f1e53faecaec44c8a991fe46448cee7c`), bound as `AUDIT` in `wrangler.toml`.
Free-plan KV allows 1,000 writes/day, and every `/protected` request writes one audit record.

## Honest status

**Deployed and verified live (2026-11-24)** at `https://ordra.adewaleagboola444.workers.dev` via Workers Builds from `slice-1`:
allow (token 1449, 200), `revoked`, `untrusted_registry` (mainnet badge), `badge_invalid`, and `invalid_token` all returned
the expected decision, and each decision appeared in `/audit` from the `ordra-audit` KV namespace with its full issues list.

**Verified live with Ordra's own demo agents (2026-12-06),** production build of `slice-1` at commit `98a1ce2`:

| Agent | Token | Registry state | `/protected` |
|---|---|---|---|
| A | `JyP9Yd9Jkhnn6E9k34XEF` (id 1531) | Active; card pinned via `/pin/` (tx `e9fa2065…b70adc`); `check_badge` `badge_valid: true`, no issues | 200 `allow` |
| B | `JyP9UvdQx1o3rMAi2XNsx` | Registered, then revoked in the testnet dApp | 403 `deny`, `revoked` |

Both agents are owned by `3fnYqbEn3uBknLFzwpgNn88g5oSU46AVA3Vxfesttaz318eR1B`. Agent A's card is served by this Worker
(`/agents/ordra-demo-a/agent-card.json`), so it no longer depends on a sleeping third-party host.

**Also verified by running (2026-11-24):**
- 42 offline tests pass (`npm test`); typecheck and wrangler bundle pass.
- The gateway handler was run under Node against the **live testnet registry** for 12 real tokens. Each produced the expected
  decision: allow, `not_found`, `revoked`, `card_missing`, `card_unreachable` (host down and 404), `hash_mismatch`,
  `badge_missing`, `badge_invalid`, and `untrusted_registry` (mainnet badge and unknown contract). The second identical request was
  served from cache.
- `wrangler dev` (local workerd) starts, serves `/protected` and `/audit`, and writes to local KV. In the build sandbox
  workerd could not reach the internet, so every live check correctly **failed closed** with `registry_unavailable`.

**Mocked in tests:** the registry HTTP layer. Policy tests replay real recorded responses. Transport failures and broken payloads
are synthetic and labelled as such.

**Untested / assumed:**
- The Durable Object SQL adapter (`src/audit-chain-do.ts`) is not covered by `npm test` (chain logic itself is tested
  offline). Verified in production on 2026-12-06 after deploy `51e7078`: allow and `revoked` decisions were appended and
  `/audit/verify` returned `ok: true`. Records written to KV before that deploy are not part of the chain.
- Observed in production: two requests for token 1449 hit the 10 s registry timeout (`registry_unavailable`) and passed a
  minute later. Likely cause (unconfirmed): `check_badge` fetches the agent card live, and that card is on a free host that
  sleeps. Ordra cannot tell a slow card host from a slow registry. Use an agent whose card host does not sleep for demos.
- The in-memory cache is per isolate. In production a repeat request often lands on another isolate and calls the registry
  again, so the cache protects the rate limit less than intended.
- The registry's real rate limit (no 429 seen in ~150 calls).
- Fixtures depend on third-party agent cards and can drift if owners change them.
- `/audit` is public. It contains only public on-chain data, but anyone can read it.

**Not built yet (by design):** payer-wallet-to-agent resolution (Ordra keys on the token, then checks the payer), spending policy, dashboard, multi-chain.

## Paid route (`/paid`, x402)

`X-Agent-Token` is a public token address, so on `/protected` anyone can present Agent A's badge. `/paid` closes that:

1. Same badge check as `/protected`. Any deny stops here.
2. `get_agent_wallet(token_id)` from the registry. No wallet: `wallet_unset`.
3. No `PAYMENT-SIGNATURE` header: **402** with x402 v2 requirements (CCD, amount, `payTo`, the facilitator's sponsor
   account) and `payer_must_be: <agent wallet>`.
4. The facilitator verifies the signed sponsored transaction against Ordra's own requirements and reports the payer
   (the transaction's sender, signature checked against the account's on-chain keys).
5. **payer must equal the agent wallet, checked before settlement**, so a wrong payer moves no money:
   `payer_not_agent_wallet`.
6. Settle (facilitator sponsors gas, submits, waits for finality). Allow, with the tx hash in the body, the
   `PAYMENT-RESPONSE` header and the audit record.

| Reason | When | HTTP |
|---|---|---|
| `wallet_unset` | agent has no payment wallet in the registry | 403 |
| `payment_unconfigured` | no valid `X402_PAY_TO` / `FACILITATOR_URL` on this deployment | 503 |
| `facilitator_unavailable` | facilitator offline or doesn't support testnet `exact` | 503 |
| `payment_required` | no payment header yet | 402 |
| `payment_invalid` | header unreadable, or the facilitator's verify said no | 402 |
| `payer_not_agent_wallet` | valid payment, wrong payer (checked before settle) | 403 |
| `payment_failed` | settlement failed or its outcome is unknown | 402 |

The facilitator is a separate Node service, `facilitator/` (Vercel functions; `scripts/facilitator/server.ts` runs the same
code locally). Concordium's x402 facilitator needs gRPC, which Workers don't have. Ordra trusts its `payer` answer, so it must be one we run. It requires a bearer token from the Worker
and only sponsors Ordra's own testnet CCD requirements. `scripts/pay.ts` is the agent side. Setup: `docs/X402-RUNBOOK.md`. Payer match is exact: an alias address of the wallet is denied.

| Status | |
|---|---|
| Verified by running | Offline tests with a mocked facilitator (`tests/paid.test.ts`). In `wrangler dev` against the live testnet registry with a mock facilitator: Agent A gets a 402 naming its real wallet; a payment the mock attributes to another account is denied and settle is never called. |
| Verified by running (production) | 2026-12-08: `npm run pay` against the live Worker (`ordra.adewaleagboola444.workers.dev`, facilitator on Vercel) settled 0.1 CCD from Agent A's registry wallet `3fnY…eR1B` to the sponsor account `3JjE…FKKfz`: tx [`ce6abe5b…f79586`](https://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash=ce6abe5b53ae9f86856d0b2fd8b659d22cbf5a6aafec39ac52933752bbf79586) (CCDScan: SUCCESS, simple transfer, sponsored). The response was `200 allow`; the decision and the payment are in the live `/audit` log (audit id `1927c602-…`) and `/audit/verify` stays `ok: true`. |
| Verified by running (local) | Two earlier settled payments through a local Worker: `15b1de7f…ace82d` (local facilitator) and `925a9a78…99b77d` (Vercel facilitator). |
| Measured | Production paid call: 8.8 s end to end (settlement waits for finality). From the builder's laptop on a slow link a call took 31 to 33 s. Gas for a sponsored transfer: about 6.7 CCD, paid by the sponsor account. Testnet CCD only. |
| Not verified | The `payer_not_agent_wallet` path against the real chain (only the mocked facilitator has exercised it). Replay or double-spend behaviour. Behaviour under load. |

**Outside use (reported, not verified by us):** the builder of Kuasa Cover told us they tested Ordra with their own agent
(testnet token 1262). We did not observe or reproduce that run.

## Pin page (`/pin/`): signing `setAgentURI` from a phone

The registry's update flow ends at "sign and submit the payload" and documents no way to do that. `/pin/` is a small
static page (served by the Worker) that asks **your own wallet** to sign one `CIS-8004.setAgentURI` transaction on
contract `12802,0` (testnet). It holds no keys. Source: `web/pin/`; rebuild with `npm run build:pin` (the bundle
`public/pin/pin.js` is committed, because Workers Builds only runs `npm test`).

Steps on the page: **Connect** (WalletConnect, Concordium's own project id) → **Check** (sends nothing) → **Sign & send**.
Check fetches the payload from the registry, verifies it is exactly the contract/entrypoint/sender/hash/URI you typed,
reads the contract schema from the chain, serialises the parameters itself and requires the result to equal the
registry's hex byte for byte. Send is refused until Check has passed for the same inputs.

| Status | What |
|---|---|
| Verified by running | Payload checks and hex parsing: `tests/pin.test.ts`, against a real recorded registry response (token 1531). |
| Verified by running | The bundle builds, typechecks, and its startup code runs under a stubbed browser environment. |
| Verified by running (2026-12-06) | Full flow on a phone with a real wallet: Connect, Check (schema read from the testnet node, byte-for-byte match with the registry payload), Sign & send. Tx `e9fa206558845fcf2d73fdc009d4ced9f0381dd9841116ca9532363ae5b70adc` set token 1531's URI and hash; `check_badge` then returned `badge_valid: true`. |
| Not covered | Check does not fetch the URI or hash what it serves; a typo in the URI would pass Check. Compare the logged URI by eye before sending. |
| Assumption | A 2x energy cap (min 60,000) is enough. Unused energy is not charged. |
