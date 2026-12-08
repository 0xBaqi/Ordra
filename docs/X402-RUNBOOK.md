# x402 laptop runbook (go/no-go: noon 9 Dec Lagos)

Goal: one real settled testnet payment from Agent A's registry wallet through `/paid`.
Everything below runs locally first. Nothing is deployed until that payment has settled.

Keys never go in the repo, in chat, or in logs. `.env*`, `keys/`, `*.export` and `*-keys.json` are gitignored.

## Accounts

| Role | Account | Needs |
|---|---|---|
| Payer (Agent A's registry wallet) | `3fnYqbEn3uBknLFzwpgNn88g5oSU46AVA3Vxfesttaz318eR1B` | its key; at least 0.1 CCD (the price) |
| Sponsor + payTo (new) | second account under the same identity | its key; a few testnet CCD for gas |

One new account is enough: the facilitator refuses sponsor == sender, but sponsor == payTo is allowed.

## 1. Setup (about 20 min)

```bash
git fetch origin && git checkout x402 && npm ci
mkdir -p keys            # gitignored
```

1. Export the payer key (`3fnY…`). If the wallet gives a JSON key export, save it as `keys/agent-a.export`.
   If it gives a 64-hex sign key, use the `_ADDRESS` + `_PRIVATE_KEY` form below.
2. Create the sponsor account in the wallet (same identity), export its key the same way (`keys/sponsor.export`).
3. Fund the sponsor from the testnet faucet in the wallet. Check that `3fnY…` has at least 0.1 CCD.
4. Create `.env` (gitignored):

```bash
# who pays gas, and receives payments
SPONSOR_KEYS_FILE=keys/sponsor.export
# or: SPONSOR_ADDRESS=...  SPONSOR_PRIVATE_KEY=<64 hex>
ORDRA_PAY_TO=<sponsor address>
FACILITATOR_TOKEN=<openssl rand -hex 32>

# who pays: Agent A's registry wallet
PAYER_KEYS_FILE=keys/agent-a.export
# or: PAYER_ADDRESS=3fnY...  PAYER_PRIVATE_KEY=<64 hex>
ORDRA_URL=http://localhost:8787
```

5. Create `.dev.vars` (gitignored) for the local Worker:

```bash
FACILITATOR_URL=http://127.0.0.1:4021
FACILITATOR_TOKEN=<same token>
X402_PAY_TO=<sponsor address>
```

## 2. The payment (the go/no-go evidence)

Three terminals:

```bash
npm run facilitator          # prints sponsor, payTo and the supported kind
npm run dev                  # local Worker on :8787, live testnet registry
npm run pay                  # Agent A pays
```

Expected from `npm run pay`: `402: pay 0.1 CCD …`, then `200 allow` with a 64-hex transaction hash and a
CCDScan link. Open the link: it should show a finalized, sponsored transfer of 0.1 CCD from `3fnY…` to the sponsor.
Then `curl localhost:8787/audit/verify` should still be `ok:true`.

**That's the go.** Send me the tx hash and the `npm run pay` output (no keys in it).

If it fails, copy the facilitator log line (`verify …` / `settle …`) and the pay output.
- `invalid_sender_signature`: wrong key for `3fnY…`, or a key-export format problem.
- `insufficient_balance`: fund the account it names.
- `facilitator_unavailable`: the facilitator isn't running, or the token differs between `.env` and `.dev.vars`.
- `registry_unavailable`: the registry is flapping again (see FINDINGS); wait a minute and re-run.

Optional clip for the video: `npm run pay -- --force` with `PAYER_*` set to a third funded account (not the
sponsor: the facilitator rejects sponsor-as-sender before Ordra's check). It should show
`403 payer_not_agent_wallet`, and nothing settles.

## 3. Host the facilitator on Vercel (after the local payment settles)

Same code, in `facilitator/` (Vercel functions under `/api`). Hobby plan, $0. Keys go into Vercel as env vars that you
set yourself; they never pass through chat or the repo.

1. vercel.com -> Add New -> Project -> import `0xBaqi/Ordra`.
   - **Root Directory: `facilitator`**. Framework preset: Other. Leave build settings empty (`vercel.json` sets them).
2. Before (or right after) the first deploy: Settings -> Git -> **Production Branch: `x402`**. `facilitator/` only
   exists on that branch until the merge. Use the production URL: preview URLs sit behind Vercel's login wall.
3. Settings -> Environment Variables (Production, mark each **Sensitive**):
   - `SPONSOR_KEYS_JSON` = the full contents of `keys/sponsor.export`
     (or `SPONSOR_ADDRESS` + `SPONSOR_PRIVATE_KEY`)
   - `FACILITATOR_TOKEN` = the same token as in `.env`
   - `ORDRA_PAY_TO` = sponsor address
   Then Deployments -> Redeploy.
4. Check it (replace the host):

```bash
curl https://<project>.vercel.app/api/healthz
curl -H "Authorization: Bearer $FACILITATOR_TOKEN" "https://<project>.vercel.app/api/healthz?deep=1"
```

The second must say `"chain":"reachable"` with the sponsor's balance. **This is the unknown**: it proves Vercel can open
gRPC to `grpc.testnet.concordium.com:20000`. If it says `unreachable`, stop and tell me; the fallback is Render's free
tier plus a keep-alive ping (same code, still $0).

5. Pay through it, still with the local Worker: in `.dev.vars` set `FACILITATOR_URL=https://<project>.vercel.app/api`,
   restart `npm run dev`, run `npm run pay`. Expect `200 allow` again, with a new tx hash.

## 4. Going live (after step 3 works)

```bash
npx wrangler secret put FACILITATOR_TOKEN          # same token
```

Then set `FACILITATOR_URL=https://<project>.vercel.app/api` and `X402_PAY_TO=<sponsor address>` in `wrangler.toml`
`[vars]`, PR `x402` into slice-1 and main, run `npm run pay` against the live URL, tick x402 + sponsored tx on Encode,
update the docs and re-record the end of the video. After the merge, switch Vercel's Production Branch back to `main`.

Laptop fallback if Vercel can't reach the chain and there's no time for Render: `cloudflared tunnel --url http://localhost:4021`
and use that URL (it changes on every restart, and `/paid` is down whenever the laptop is).
