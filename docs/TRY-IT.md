# Try Ordra yourself

Everything below runs against the live deployment on Concordium **testnet**:
`https://ordra.adewaleagboola444.workers.dev`

## From a phone or any browser (no tools)

Open **https://ordra.adewaleagboola444.workers.dev/** and tap a preset:

| Preset | Token | Expected |
|---|---|---|
| Agent A (active) | `JyP9Yd9Jkhnn6E9k34XEF` | **ALLOW**, HTTP 200, with token id 1531 and owner account |
| Agent B (revoked) | `JyP9UvdQx1o3rMAi2XNsx` | **DENY `revoked`**, HTTP 403 |
| Mainnet badge | `Mf22oWt8BKonzdwrwFqCM` | **DENY `untrusted_registry`**, HTTP 403 (real badge, wrong network) |
| Garbage token | `not a token` | **DENY `invalid_token`**, HTTP 401 |

Then tap **Show audit log** (every call you just made is there, newest first, with the
registry's full check list) and **Verify audit chain** (re-walks the hash chain and reports
`ok: true` and the head hash, or the first broken link).

You can also paste any testnet agent's token address, e.g. one you register yourself in the
[testnet Agent Registry dApp](https://testnet-agent-registry.concordium.com/).

## From a terminal

```sh
BASE=https://ordra.adewaleagboola444.workers.dev

# allow
curl -i -H 'X-Agent-Token: JyP9Yd9Jkhnn6E9k34XEF' $BASE/protected
# deny: revoked
curl -i -H 'X-Agent-Token: JyP9UvdQx1o3rMAi2XNsx' $BASE/protected
# deny: untrusted_registry (mainnet badge)
curl -i -H 'X-Agent-Token: Mf22oWt8BKonzdwrwFqCM' $BASE/protected
# deny: invalid_token
curl -i $BASE/protected

# audit trail and integrity check
curl -s "$BASE/audit?limit=5"
curl -s $BASE/audit/verify
```

## Cross-check Ordra against the registry directly

Ordra's answer should always agree with Concordium's own service:

- Agent A: https://agent-registry-mcp.concordium.com/v1/check-badge/JyP9Yd9Jkhnn6E9k34XEF?network=testnet
  (`badge_valid: true`, on-chain hash = computed card hash `107507af…3878e22`)
- Agent A's card, served by Ordra: https://ordra.adewaleagboola444.workers.dev/agents/ordra-demo-a/agent-card.json
- The transaction that pinned that card: https://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash=e9fa206558845fcf2d73fdc009d4ced9f0381dd9841116ca9532363ae5b70adc

## Run the tests (offline)

```sh
npm ci
npm test          # policy, audit chain, card hashes, pin payload parsing: no network needed
npm run typecheck
```

## Re-pin a card (owner only)

`/pin/` lets the agent's owner point the agent at a new card and hash from a phone wallet
(WalletConnect). Press **Check** first: it compares the registry's payload with the on-chain
schema byte for byte and sends nothing. Read the logged URI before **Sign & send**.
