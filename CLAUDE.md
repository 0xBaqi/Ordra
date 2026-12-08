# Ordra: instructions for AI coding tools

Ordra is an enforcement gateway for AI agents: it sits in front of an API,
checks the calling agent against the Concordium Agent Registry (CIS-8004),
applies a policy, returns allow/deny, and audits every decision.
Built for the Concordium Trusted Agents Hackathon (deadline 2026-12-09 23:59 UTC).

## Rules

1. Testnet only. Pass `network: "testnet"` explicitly on every registry call.
2. Fail closed. If the registry is unreachable or returns something we can't
   parse, deny with `registry_unavailable`. Never allow on uncertainty.
3. No secrets, private keys or wallet seeds in the repo or logs. Config goes
   through wrangler vars/secrets; document keys in `.dev.vars.example`.
   Never commit `.dev.vars` or `.env*`.
4. Never guess MCP parameter names. Schemas are in `docs/FINDINGS.md` and
   `docs/probe-output.json`; re-run `scripts/probe.ts` if in doubt.
5. Test fixtures must be real recorded responses (`scripts/probe.ts --fixtures`)
   or clearly labelled synthetic data. Never invent token addresses or tx hashes.
6. Tests must not need live network. The registry client sits behind an
   interface; tests use a mock.
7. Don't deploy. Don't add unrequested features: no dashboard, multi-chain,
   or spending policy. x402 is approved (owner, 2026-12-07) as ONE route, `/paid`,
   on branch `x402`: badge check -> x402 payment -> payer must equal the agent's
   registry wallet -> allow. Merge/deploy only after a real testnet payment has
   settled and tests pass. Go/no-go: noon 2026-12-09 Lagos; no settled payment by
   then means stop and keep the current submission.
8. Keep the README honest: what works, what is mocked, what is untested.
9. Small commits on a feature branch; PR description must separate
   "verified by running" from "assumed".
10. Stop and ask the owner if registry behaviour contradicts these facts or a
    design choice would change the demo.

## Registry facts (verified 2026-11-24, see docs/FINDINGS.md)

- Hosted MCP: `https://agent-registry-mcp.concordium.com/mcp`, JSON-RPC 2.0,
  plain JSON responses, no auth, CORS open. Health: `/healthz`.
  REST twin: `GET /v1/check-badge/{id}`. OpenAPI: `/openapi.json`.
- Rate-limited per IP (429 + Retry-After per docs; limit unknown). Cache results.
- Testnet CIS-8004 contract `12802,0`, CIS-8 `12801,0`. Explorer: testnet.ccdscan.io.
- `check_badge({id, network?})`: the tool result is a JSON string in
  `result.content[0].text`. Has `checks{}` (short-circuits), `badge_valid`, `issues[]`.
  It fetches the off-chain agent card live, so results depend on card host uptime.
- `is_active`, `get_agent_wallet`, `verify_agent_card` take `token_id`, not a token address.
- `check_badge` ignores `network` when the token belongs to another network's registry.
  Always check `response.network` and `expected.contracts.cis8004` against config.
- The badge's `verification` block is pointers, not an identity attestation. No registry
  tool returns owner identity attributes.
- `get_agent_wallet({token_id, network})`: text = `{"agent_wallet": "<account>" | null}`.
  Null when unset (and for a token with no agent). Recorded in tests/fixtures/get_agent_wallet/.
  Token 1531 (Agent A) wallet = its owner account 3fnY…eR1B (2026-12-07).

## x402 facts (@x402/concordium + @x402/core 2.33.0, read from package source 2026-12-07)

- Scheme `exact`, V1 sponsored txs. Client sender-signs; facilitator checks, adds the
  sponsor signature, submits, waits for finality. Client and facilitator need gRPC (Node).
- The server side (`@x402/concordium/exact/server` + `@x402/core/http`) has no gRPC and
  bundles and runs in workerd (checked with wrangler dev 2026-12-07).
- Facilitator `verify()` returns `payer = tx.header.sender` after checking the sender
  signature against the account's on-chain keys. Ordra trusts that answer only because it
  runs its own facilitator.
- Check payer == agent wallet BETWEEN verify and settle. After settle the money has moved.
- Testnet CAIP-2: `ccd:4221332d34e1694168c2a0c0b3fd0f27`. Price must be explicit
  `{amount, asset: "CCD"}` (microCCD); money strings default to USDR.
- Facilitator rejects sponsor == sender; payTo may be any other account.
- Settlement on testnet: verified by running 2026-12-08, including on production (tx ce6abe5b…, see README). Gas for a sponsored transfer is about 6.7 CCD; a production paid call took 8.8 s.

## Policy (owner-approved 2026-11-24)

Reason code = first root cause, in this order: untrusted_registry, not_found, revoked,
card_missing, card_unreachable, hash_mismatch, badge_missing, badge_invalid.
Plus invalid_token (bad header), registry_unavailable, registry_malformed (schema failure),
audit_unavailable. card_unreachable: retry once if the host didn't answer; never cache
failures longer than 5 s. Store the full check_badge issues list in every audit record.
Changing the policy means bumping POLICY_VERSION in src/policy.ts.

## Commands

`npm test` (offline) · `npm run typecheck` · `npm run build` (dry-run bundle) · `npm run dev`
