// Ordra's x402 facilitator: request handling only (no gRPC here, so it's testable offline).
// core.ts wires in the real Concordium scheme; api/*.ts (Vercel) and scripts/facilitator/server.ts
// (laptop) are thin HTTP adapters around handle().
//
// This service holds the sponsor key and pays gas for every settled payment. It is reachable
// over a public tunnel, so it is NOT a general-purpose facilitator:
//   - every call except /healthz needs `Authorization: Bearer <FACILITATOR_TOKEN>`
//   - requirements must be testnet, CCD, payTo == ORDRA_PAY_TO, amount <= MAX_AMOUNT
// Without those, anyone who finds the URL could make the sponsor pay gas for their transfers.
import { timingSafeEqual } from "node:crypto";
import type { PaymentPayload, PaymentRequirements, SettleResponse, SupportedResponse, VerifyResponse } from "@x402/core/types";

export const TESTNET_CAIP2 = "ccd:4221332d34e1694168c2a0c0b3fd0f27";

export interface Core {
  getSupported(): Pick<SupportedResponse, "extensions" | "signers"> & { kinds: Array<{ x402Version: number; scheme: string; network: string; extra?: Record<string, unknown> }> };
  verify(p: PaymentPayload, r: PaymentRequirements): Promise<VerifyResponse>;
  settle(p: PaymentPayload, r: PaymentRequirements): Promise<SettleResponse>;
  /** Reads the sponsor account from the chain. Proves this host can reach the gRPC node. */
  chainCheck?(): Promise<{ sponsor_balance_microccd: string }>;
}

export interface HandlerConfig {
  token: string;
  payTo: string;
  maxAmountMicroCcd: bigint;
  feePayer: string;
  log?: (line: string) => void;
}

export interface Reply {
  status: number;
  body: unknown;
}

export const MAX_BODY_BYTES = 64 * 1024;

export async function handle(
  core: Core,
  cfg: HandlerConfig,
  req: { method: string; path: string; authorization: string | undefined; body: string; deep?: boolean },
): Promise<Reply> {
  const log = cfg.log ?? (() => {});
  const isHealth = req.method === "GET" && req.path === "/healthz";

  if (isHealth && !req.deep) {
    return { status: 200, body: { ok: true, network: TESTNET_CAIP2, fee_payer: cfg.feePayer } };
  }
  if (!authorized(req.authorization, cfg.token)) return { status: 401, body: { error: "unauthorized" } };

  // Deep health (token required, so it can't be used to spam the node): talk to the chain.
  if (isHealth) {
    if (!core.chainCheck) return { status: 501, body: { error: "no chain check" } };
    try {
      const c = await core.chainCheck();
      return { status: 200, body: { ok: true, chain: "reachable", network: TESTNET_CAIP2, fee_payer: cfg.feePayer, ...c } };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { status: 502, body: { ok: false, chain: "unreachable", message: msg.slice(0, 300) } };
    }
  }

  if (req.method === "GET" && req.path === "/supported") return { status: 200, body: core.getSupported() };

  if (req.method !== "POST" || (req.path !== "/verify" && req.path !== "/settle")) {
    return { status: 404, body: { error: "not_found" } };
  }
  if (req.body.length > MAX_BODY_BYTES) return { status: 413, body: { error: "body_too_large" } };

  let parsed: { paymentPayload?: PaymentPayload; paymentRequirements?: PaymentRequirements };
  try {
    parsed = JSON.parse(req.body);
  } catch {
    return { status: 400, body: { error: "body_not_json" } };
  }
  const { paymentPayload, paymentRequirements: r } = parsed;
  if (!paymentPayload || !r) return { status: 400, body: { error: "missing paymentPayload or paymentRequirements" } };

  const refused = refuse(r, cfg);
  if (refused) {
    log(`${req.path} refused: ${refused}`);
    return req.path === "/verify"
      ? { status: 200, body: { isValid: false, invalidReason: "requirements_not_allowed", invalidMessage: refused } }
      : { status: 200, body: { success: false, errorReason: "requirements_not_allowed", errorMessage: refused, transaction: "", network: r.network } };
  }

  try {
    if (req.path === "/verify") {
      const v = await core.verify(paymentPayload, r);
      log(`verify isValid=${v.isValid} payer=${v.payer ?? "-"}${v.invalidReason ? ` reason=${v.invalidReason}` : ""}`);
      return { status: 200, body: v };
    }
    const s = await core.settle(paymentPayload, r);
    log(`settle success=${s.success} tx=${s.transaction || "-"} payer=${s.payer ?? "-"}${s.errorReason ? ` reason=${s.errorReason}` : ""}`);
    return { status: 200, body: s };
  } catch (err) {
    // Unexpected failure (e.g. gRPC down). 502 makes Ordra treat it as facilitator_unavailable.
    const msg = err instanceof Error ? err.message : String(err);
    log(`${req.path} error: ${msg.slice(0, 300)}`);
    return { status: 502, body: { error: "facilitator_error", message: msg.slice(0, 300) } };
  }
}

/** Why these requirements are not ones this facilitator sponsors, or null if they are. */
export function refuse(r: PaymentRequirements, cfg: HandlerConfig): string | null {
  if (r.scheme !== "exact") return "scheme must be exact";
  if (r.network !== TESTNET_CAIP2) return "testnet only";
  if (r.asset !== "CCD") return "CCD only";
  if (r.payTo !== cfg.payTo) return "payTo is not Ordra's account";
  if (!/^[1-9][0-9]*$/.test(String(r.amount)) || BigInt(r.amount) > cfg.maxAmountMicroCcd) return "amount out of range";
  if (r.extra?.feePayer !== cfg.feePayer) return "feePayer is not this facilitator";
  return null;
}

function authorized(header: string | undefined, token: string): boolean {
  if (!header?.startsWith("Bearer ")) return false;
  const a = Buffer.from(header.slice(7));
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}
