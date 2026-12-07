# Ordra: submission summary

Concordium Trusted Agents Hackathon (Encode Club × Concordium), deadline 9 Dec 2026 23:59 UTC.

## Required items

| Item | Where |
|---|---|
| Description | Below |
| Public code repository | https://github.com/0xBaqi/Ordra |
| Demo video (≤ 3 min) | https://youtu.be/laRRmWItOoo |
| CCDExplorer link | Agent A card pin, `CIS-8004.setAgentURI` on `12802,0`: https://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash=e9fa206558845fcf2d73fdc009d4ced9f0381dd9841116ca9532363ae5b70adc |
| Short plan for going live | [GOING-LIVE.md](GOING-LIVE.md) |
| Concordium component used | Agent Registry (CIS-8004) and the Verified by Concordium badge, testnet |

## Description

**Ordra is a gate that decides whether an AI agent may use your API, based on its Concordium identity.**

Agents are starting to call APIs on their own. A provider can't tell an agent with an accountable
owner from a throwaway script with a key. Ordra sits in front of the API. Every call must carry
the agent's badge (its CIS-8004 token address). Ordra checks it live against the Concordium Agent
Registry and allows the call only if the agent is registered on the trusted registry, Active, and
its agent card still matches the hash its owner pinned on-chain. Anything else is denied with a
specific reason. If the registry can't be reached or returns something unexpected, Ordra denies.
It never allows on uncertainty.

Every decision, allow or deny, is written to a hash-chained audit log with the registry's full
check list, and anyone can re-verify the chain at `/audit/verify`. Revoking an agent on-chain
cuts its access at every API behind Ordra.

Live on testnet with two demo agents owned by the builder: Agent A (active, card hosted by Ordra
and pinned on-chain from a phone wallet using Ordra's `/pin/` page) is allowed; Agent B (registered,
then revoked) is denied `revoked`. A real mainnet badge is denied `untrusted_registry`.

What we found building it (details in [FINDINGS.md](FINDINGS.md)): `check_badge` evaluates a
badge on its own network even when asked for testnet, so a gateway must check the network and
contract itself; and the dApp offers no way to update an agent's card, so we built `/pin/` to sign
`setAgentURI` from a phone wallet.

**Try it:** https://ordra.adewaleagboola444.workers.dev — tap a preset. Full steps: [TRY-IT.md](TRY-IT.md).

## Demo video script (≤ 3 min)

| Time | Show | Say |
|---|---|---|
| 0:00–0:20 | Title / README top | "Agents call APIs now. Providers can't tell an accountable agent from a script. Ordra is a gate that checks the agent's Concordium identity on every call." |
| 0:20–0:45 | Testnet dApp: Agent A and Agent B, owned by my account | "Two agents I registered on the Concordium testnet Agent Registry. A is active. B I revoked." |
| 0:45–1:15 | Try page → Agent A → ALLOW | "Agent A sends its badge. Ordra checks the registry live: registered, active, card hash matches what's on-chain. Allowed." |
| 1:15–1:35 | Agent B → DENY revoked | "Same request from B. The owner revoked it on-chain, so it's denied, immediately, with a reason." |
| 1:35–1:55 | Mainnet badge → DENY untrusted_registry; garbage → invalid_token | "A real badge from the wrong network is rejected. The registry would have evaluated it; Ordra checks the network itself." |
| 1:55–2:25 | Show audit log → Verify audit chain | "Every decision is logged with the registry's full check list, hash-chained. Anyone can verify nothing was edited or deleted." |
| 2:25–2:45 | `/pin/` page + CCDScan tx | "The dApp can't update an agent's card, so Ordra ships a page that pins a new card hash from a phone wallet. Here's that transaction." |
| 2:45–3:00 | GOING-LIVE.md | "Next: mainnet config, self-hosted registry, request signing with the agent's key, and anchoring the audit head on-chain." |
