# Ordra: submission summary

Concordium Trusted Agents Hackathon (Encode Club × Concordium), deadline 9 Dec 2026 23:59 UTC.

## Required items

| Item | Where |
|---|---|
| Description | Below |
| Public code repository | https://github.com/0xBaqi/Ordra |
| Demo video (≤ 3 min) | https://youtu.be/KI6MqZLJ33Y |
| CCDExplorer link | x402 payment through the live gateway (0.1 CCD, Agent A wallet → sponsor, sponsored): https://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash=ce6abe5b53ae9f86856d0b2fd8b659d22cbf5a6aafec39ac52933752bbf79586 · Agent A card pin, `CIS-8004.setAgentURI` on `12802,0`: https://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash=e9fa206558845fcf2d73fdc009d4ced9f0381dd9841116ca9532363ae5b70adc |
| Short plan for going live | [GOING-LIVE.md](GOING-LIVE.md) |
| Concordium component used | Agent Registry (CIS-8004) and the Verified by Concordium badge; x402 on Concordium with sponsored CCD transactions (`@x402/concordium`). All testnet. |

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

**Paid route (x402).** A badge is a public token address, so anyone can present it. `/paid` asks for
an x402 payment in testnet CCD and requires the payer to be the agent's own wallet from the registry
(`get_agent_wallet`), checked before settlement, so a wrong payer moves no money. Ordra runs its own
facilitator (sponsored transactions; the sponsor pays gas). Settled on the live deployment:
[`ce6abe5b…f79586`](https://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash=ce6abe5b53ae9f86856d0b2fd8b659d22cbf5a6aafec39ac52933752bbf79586).

What we found building it (details in [FINDINGS.md](FINDINGS.md)): `check_badge` evaluates a
badge on its own network even when asked for testnet, so a gateway must check the network and
contract itself; and the dApp offers no way to update an agent's card, so we built `/pin/` to sign
`setAgentURI` from a phone wallet.

**Try it:** https://ordra.adewaleagboola444.workers.dev — tap a preset. Full steps: [TRY-IT.md](TRY-IT.md).

## Demo video (2:57, as recorded)

| Time | Show | Say |
|---|---|---|
| 0:00–0:18 | Title | "Agents call APIs now. Providers can't tell an accountable agent from a script. Ordra is a gate that checks the agent's Concordium identity on every call." |
| 0:18–0:34 | How it works | One rule in front of the API: registered on the trusted registry, Active, card matches the hash pinned on-chain. |
| 0:34–0:50 | Testnet dApp: Agent A and Agent B, owned by my account | "Two agents I registered on the Concordium testnet Agent Registry. A is active. B I revoked." |
| 0:50–1:06 | Try page → Agent A → ALLOW | "Agent A sends its badge. Ordra checks the registry live: registered, active, card hash matches what's on-chain. Allowed." |
| 1:06–1:14 | Agent B → DENY revoked | "The owner revoked it on-chain, so it's denied, immediately, with a reason." |
| 1:14–1:34 | Mainnet badge → DENY untrusted_registry; garbage → invalid_token | "A real badge from the wrong network is rejected. Ordra checks the network itself." |
| 1:34–1:50 | Audit log → Verify audit chain | "Every decision is logged with the registry's full check list, hash-chained. Anyone can verify nothing was edited or deleted." |
| 1:50–2:06 | `/pin/` page + CCDScan tx | "The dApp can't update an agent's card, so Ordra ships a page that pins a new card hash from a phone wallet. Here's that transaction." |
| 2:06–2:15 | Try page: Agent A allowed | "A badge is a public token address, so anyone can present Agent A's badge." |
| 2:15–2:28 | /paid flow | "Slash paid asks for an x402 payment, and the payer must be the agent's own wallet from the registry. Ordra checks that before any money moves." |
| 2:28–2:37 | Terminal: `npm run pay` against production | "Agent A pays 0.1 testnet CCD to the live gateway. Ordra checks the payer, settles, and allows." |
| 2:37–2:44 | CCDScan tx + audit verify | "The transfer is on CCDScan, and the decision is in the hash-chained audit log." |
| 2:44–2:57 | Next + outro | "Next: mainnet, a self-hosted registry, and anchoring the audit head on-chain." |
