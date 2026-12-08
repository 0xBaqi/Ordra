# Plan for going live

## Who it's for

An API provider that wants to accept traffic from AI agents, but only from agents someone is
accountable for. Today that provider either accepts every API key or builds their own vetting.
Ordra lets them put one rule in front of the API: *the caller must present a Concordium badge
that is registered, active, unchanged since its owner pinned it, and on the registry we trust.*
Revoking an agent on-chain cuts its access everywhere Ordra runs, within the cache TTL (60 s).

## What already works (testnet)

- Live gateway on Cloudflare Workers, fail-closed policy with ordered reason codes.
- Every decision recorded with the registry's full check list, in a hash-chained log with a
  public integrity check (`/audit/verify`).
- Owner tooling: card hosting gated by a hash manifest test, and `/pin/` to re-pin a card from a
  phone wallet.

## Steps to mainnet

1. **Config switch.** Set `NETWORK=mainnet`, `REGISTRY_CONTRACT=10082,0`. The trust check already
   rejects badges from any other network or contract, so a testnet badge cannot pass on mainnet.
2. **Own the registry dependency.** Run Concordium's MCP server and indexer ourselves (both are
   published) instead of the shared hosted endpoint, whose rate limit is unknown. Ordra already
   fails closed if it is slow; self-hosting removes that as a source of false denials.
3. **Shared cache.** The current cache is per isolate. Move it to the Workers Cache API so a
   badge is checked once per TTL across the fleet, and so revocation latency is predictable.
4. **Anchor the audit chain.** Periodically write the chain head hash to Concordium in a
   transaction memo, so a third party can prove the log wasn't rewritten by the operator.
   Lock down `/audit` behind provider auth; keep `/audit/verify` public.
5. **Per-provider policy.** Let each provider choose its trusted registries and, for example,
   whether a temporarily unreachable card host is a hard deny or allowed from a recent cache.
6. **Packaging.** Ship Ordra as a drop-in Worker / middleware (`checkAgent()` is already a
   pure function behind interfaces) so a provider adds it in front of an existing API.

## Next features (not built, by choice)

- **Owner attributes.** A badge proves registration and ownership, not who the owner is.
  Add a Concordium ID zero-knowledge proof (e.g. "owner is a verified business in the EU")
  as an optional policy condition.
- **Request signing on `/protected`.** On `/protected` the token address in the header is public;
  anyone can present it. `/paid` (built, below) closes that for paid calls, because the payment must
  come from the agent's registry wallet. Free calls still need the agent to sign each request with
  its registered key (CIS-8 binding), and Ordra to verify that signature.

## Built since the first submission

- **Paid access (x402), `/paid`.** Badge check, then an x402 payment in testnet CCD whose payer must
  equal the agent's registry wallet, checked before settlement. Settled on production on 2026-12-08
  (see README). For mainnet: a sponsor account funded for gas (about 6.7 CCD per sponsored transfer on
  testnet), the facilitator token rotated, and a decision on whether the provider or the agent pays gas.

## Known limits

See the "Honest status" section of the [README](../README.md).
