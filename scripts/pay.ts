// Pay for GET /paid as an agent: ask, read the 402, sign a sponsored CCD transfer, retry.
//
//   npm run pay                       Agent A pays from its registry wallet (expects allow)
//   npm run pay -- --force            sign even if this key is NOT the required payer
//                                     (shows payer_not_agent_wallet; denied before settle, costs nothing)
//
// Env (.env, never committed):
//   PAYER_KEYS_FILE, or PAYER_ADDRESS + PAYER_PRIVATE_KEY   the paying account
//   ORDRA_URL     default https://ordra.adewaleagboola444.workers.dev (use http://localhost:8787 for wrangler dev)
//   AGENT_TOKEN   default JyP9Yd9Jkhnn6E9k34XEF (Agent A, token 1531)
import { AccountAddress } from "@concordium/web-sdk";
import { ExactConcordiumScheme } from "@x402/concordium/exact/client";
import { decodePaymentRequiredHeader, decodePaymentResponseHeader, encodePaymentSignatureHeader } from "@x402/core/http";
import type { PaymentPayload } from "@x402/core/types";
import { loadSigner } from "../facilitator/lib/ccd-signer.js";

const ORDRA = (process.env.ORDRA_URL ?? "https://ordra.adewaleagboola444.workers.dev").replace(/\/$/, "");
const AGENT = process.env.AGENT_TOKEN ?? "JyP9Yd9Jkhnn6E9k34XEF";
const force = process.argv.includes("--force");

async function main() {
  const payer = loadSigner("PAYER");
  console.log(`payer ${payer.address} (${payer.source})\nagent token ${AGENT}\n`);

  // 1. Ask without paying.
  const first = await fetch(`${ORDRA}/paid`, { headers: { "x-agent-token": AGENT } });
  const firstBody = (await first.json()) as Record<string, any>;
  if (first.status !== 402 || firstBody.reason !== "payment_required") {
    console.log(`expected 402 payment_required, got ${first.status}:`, firstBody);
    process.exit(1);
  }
  const header = first.headers.get("payment-required");
  if (!header) throw new Error("402 without a PAYMENT-REQUIRED header");
  const required = decodePaymentRequiredHeader(header);
  const req = required.accepts[0];
  if (!req) throw new Error("402 lists no accepted payment");
  console.log(`402: pay ${Number(req.amount) / 1e6} ${req.asset} to ${req.payTo}, gas sponsored by ${req.extra?.feePayer}`);
  console.log(`     payer must be ${firstBody.payer_must_be}`);

  if (firstBody.payer_must_be !== payer.address && !force) {
    console.log("\nthis key is not the agent's wallet; Ordra will refuse it. Re-run with --force to see that.");
    process.exit(1);
  }

  // 2. Build and sender-sign the sponsored transfer (fetches our nonce from the testnet node).
  const scheme = new ExactConcordiumScheme({ accountAddress: AccountAddress.fromBase58(payer.address), signer: payer.signer });
  const partial = await scheme.createPaymentPayload(2, req);
  const payload: PaymentPayload = { ...partial, accepted: req, resource: required.resource };

  // 3. Retry with the payment. Ordra verifies, checks payer == agent wallet, then settles (~10 s).
  const t0 = Date.now();
  const second = await fetch(`${ORDRA}/paid`, {
    headers: { "x-agent-token": AGENT, "payment-signature": encodePaymentSignatureHeader(payload) },
  });
  const body = (await second.json()) as Record<string, any>;
  console.log(`\n${second.status} ${body.decision} ${body.reason ?? ""} (${Date.now() - t0} ms)`);
  if (body.detail) console.log(`detail: ${body.detail}`);
  if (body.payment) console.log(`payment: ${JSON.stringify(body.payment, null, 2)}`);
  const settled = second.headers.get("payment-response");
  if (settled) console.log(`PAYMENT-RESPONSE: ${JSON.stringify(decodePaymentResponseHeader(settled))}`);
  console.log(`audit id: ${body.audit_id}  (check ${ORDRA}/audit and ${ORDRA}/audit/verify)`);
  process.exit(body.decision === "allow" ? 0 : 2);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
