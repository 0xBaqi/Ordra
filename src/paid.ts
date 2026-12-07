// GET /paid: badge check -> agent wallet -> x402 payment -> payer == agent wallet -> settle -> allow.
//
// Why the payer check exists: X-Agent-Token is a public token address, so anyone can send
// Agent A's badge. Only Agent A's wallet can sign a payment from that wallet, so requiring
// payer == get_agent_wallet(token_id) proves control of the agent's registered wallet.
//
// Order matters. The payer check runs BETWEEN verify() and settle(): verify moves no money,
// settle does. A wrong payer is denied before anything is submitted on chain.
//
// One audit record per request, written last, covering the badge check and the payment.
import type { PaymentAudit } from "./audit";
import type { TtlCache } from "./cache";
import { decideAgent, writeAudit, type GatewayDeps, type GatewayResult } from "./gateway";
import { json, statusFor } from "./http";
import { buildRequirements, type ConfigResult, type Facilitator, type FacilitatorOutcome } from "./payment";
import { POLICY_VERSION, type Decision, type ReasonCode } from "./policy";
import { decodePaymentSignatureHeader, encodePaymentRequiredHeader, encodePaymentResponseHeader } from "@x402/core/http";
import type { PaymentPayload, PaymentRequirements, SupportedResponse } from "@x402/core/types";

export interface PaidDeps {
  gateway: GatewayDeps;
  config: ConfigResult;
  facilitator: Facilitator | null; // null = FACILITATOR_URL unset
  supportedCache: TtlCache<FacilitatorOutcome<SupportedResponse>>;
}

const SUPPORTED_TTL_MS = 60_000;

export async function handlePaid(request: Request, deps: PaidDeps): Promise<Response> {
  const req = { method: request.method, path: "/paid" };
  const badge = await decideAgent(request.headers.get("x-agent-token"), req, deps.gateway);
  if (badge.decision === "deny") return respond(await writeAudit(badge, deps.gateway), deps);

  const payment: PaymentAudit = { agent_wallet: null, requirements: null, verify: null, settle: null };
  const deny = (reason: ReasonCode, retryable: boolean, detail?: string, extra: Partial<Done> = {}) =>
    finish(badge, payment, { decision: "deny", reason, retryable, ...(detail ? { detail } : {}) }, deps, extra);

  // 1. Who is allowed to pay: the agent's registry wallet.
  const tokenId = badge.record.registry.data?.token_id;
  if (tokenId === undefined) return deny("registry_malformed", false, "check_badge returned no token_id");
  const w = await deps.gateway.registry.getAgentWallet(tokenId);
  if (w.kind === "unavailable") return deny("registry_unavailable", true, `get_agent_wallet: ${w.detail}`);
  if (w.kind === "malformed") return deny("registry_malformed", false, w.detail);
  if (w.wallet === null) return deny("wallet_unset", false, `agent ${tokenId} has no payment wallet in the registry`);
  const wallet = w.wallet;
  payment.agent_wallet = wallet;

  // 2. What to pay: our config + the facilitator's sponsor account.
  if (!deps.config.ok) return deny("payment_unconfigured", false, deps.config.detail);
  if (!deps.facilitator) return deny("payment_unconfigured", false, "FACILITATOR_URL is not set");
  const sup = await supported(deps);
  if (sup.kind === "unavailable") return deny("facilitator_unavailable", true, `facilitator offline: ${sup.detail}`);
  const built = await buildRequirements(deps.config.config, sup.data);
  if (!built.ok) return deny("facilitator_unavailable", true, built.detail);
  const requirements = built.requirements;
  payment.requirements = {
    network: requirements.network,
    asset: requirements.asset,
    amount: requirements.amount,
    pay_to: requirements.payTo,
    fee_payer: String(requirements.extra.feePayer),
  };

  // 3. No payment yet: answer 402 with the requirements.
  const header = request.headers.get("payment-signature");
  if (!header) {
    return deny("payment_required", false, `pay ${requirements.amount} microCCD from the agent wallet`, {
      challenge: challenge(request, requirements, wallet),
    });
  }

  let payload: PaymentPayload;
  try {
    payload = decodePaymentSignatureHeader(header);
  } catch {
    return deny("payment_invalid", false, "PAYMENT-SIGNATURE is not base64-encoded JSON");
  }
  if (payload?.x402Version !== 2 || typeof payload.payload !== "object" || payload.payload === null) {
    return deny("payment_invalid", false, "PAYMENT-SIGNATURE is not an x402 v2 payment payload");
  }

  // 4. Verify against OUR requirements (never the client's `accepted` copy).
  const v = await deps.facilitator.verify(payload, requirements);
  if (v.kind === "unavailable") return deny("facilitator_unavailable", true, `verify: ${v.detail}`);
  payment.verify = {
    is_valid: v.data.isValid,
    ...(v.data.invalidReason ? { invalid_reason: v.data.invalidReason } : {}),
    ...(v.data.payer ? { payer: v.data.payer } : {}),
  };
  if (!v.data.isValid) return deny("payment_invalid", false, v.data.invalidReason ?? "facilitator rejected the payment");
  if (!v.data.payer) return deny("payment_invalid", false, "facilitator verified the payment but named no payer");

  // 5. The check that matters. Exact string match: an alias of the wallet is denied (fail closed).
  if (v.data.payer !== wallet) {
    return deny("payer_not_agent_wallet", false, `payer ${v.data.payer} is not the agent wallet ${wallet}`);
  }

  // 6. Settle. From here money may move.
  const s = await deps.facilitator.settle(payload, requirements);
  if (s.kind === "unavailable") {
    // Settle may have been submitted before the connection dropped. A retry with the same
    // payload can't pay twice: the chain rejects a reused nonce.
    return deny("payment_failed", true, `settle did not answer, outcome unknown: ${s.detail}`);
  }
  payment.settle = {
    success: s.data.success,
    transaction: s.data.transaction ?? "",
    ...(s.data.network ? { network: s.data.network } : {}),
    ...(s.data.errorReason ? { error_reason: s.data.errorReason } : {}),
  };
  if (!s.data.success) return deny("payment_failed", false, s.data.errorReason ?? "settlement failed");
  if (s.data.payer && s.data.payer !== wallet) {
    // Defence in depth; the facilitator re-checks the on-chain sender too.
    return deny("payer_not_agent_wallet", false, `settled payer ${s.data.payer} is not the agent wallet ${wallet}`);
  }

  return finish(badge, payment, { decision: "allow", reason: null, retryable: false }, deps, {
    settleHeader: encodePaymentResponseHeader(s.data),
  });
}

/** For the try page: is the payment side usable right now? Not a decision, so not audited. */
export async function paidStatus(deps: PaidDeps): Promise<Response> {
  if (!deps.config.ok) return json({ facilitator: "unconfigured", detail: deps.config.detail }, 200);
  const base = {
    network: deps.config.config.network,
    price: { amount: deps.config.config.amountMicroCcd, asset: "CCD", unit: "microCCD" },
    pay_to: deps.config.config.payTo,
  };
  if (!deps.facilitator) return json({ facilitator: "unconfigured", detail: "FACILITATOR_URL is not set", ...base }, 200);
  const sup = await supported(deps);
  if (sup.kind === "unavailable") return json({ facilitator: "offline", detail: sup.detail, ...base }, 200);
  const built = await buildRequirements(deps.config.config, sup.data);
  if (!built.ok) return json({ facilitator: "offline", detail: built.detail, ...base }, 200);
  return json({ facilitator: "online", fee_payer: built.requirements.extra.feePayer, ...base }, 200);
}

interface Done {
  challenge?: ReturnType<typeof challenge>;
  settleHeader?: string;
}

async function finish(badge: GatewayResult, payment: PaymentAudit, decision: Decision, deps: PaidDeps, extra: Partial<Done>) {
  const { detail: _badgeDetail, ...badgeRecord } = badge.record;
  const record = {
    ...badgeRecord,
    decision: decision.decision,
    reason: decision.reason,
    retryable: decision.retryable,
    ...(decision.detail ? { detail: decision.detail } : {}),
    payment,
  };
  const written = await writeAudit({ ...decision, record }, deps.gateway);
  return respond(written, deps, extra);
}

function respond(result: GatewayResult, deps: PaidDeps, extra: Partial<Done> = {}): Response {
  const base = {
    decision: result.decision,
    reason: result.reason,
    retryable: result.retryable,
    policy_version: POLICY_VERSION,
    audit_id: result.record.id,
    ...(result.detail ? { detail: result.detail } : {}),
  };
  const settle = result.record.payment?.settle;
  // If we settled but then couldn't audit, still hand the payer their transaction hash.
  const tx = settle?.success ? { payment: paymentSummary(result) } : {};

  if (result.decision === "allow") {
    const data = result.record.registry.data;
    return json({
      ...base,
      agent: { token_address: data?.token_address, token_id: data?.token_id, owner_account: data?.on_chain?.owner_account },
      ...tx,
      resource: "Access granted. Paid by the agent's own registry wallet.",
    }, 200, extra.settleHeader ? { "payment-response": extra.settleHeader } : {});
  }

  const status = statusFor(result.reason, result.retryable);
  const headers: Record<string, string> = {};
  if (status === 503 && result.retryable) headers["retry-after"] = String(Math.max(1, deps.gateway.failureTtlMs / 1000));
  if (extra.challenge && result.reason === "payment_required") {
    headers["payment-required"] = encodePaymentRequiredHeader(extra.challenge.paymentRequired);
    return json({ ...base, ...extra.challenge.body }, status, headers);
  }
  return json({ ...base, ...tx }, status, headers);
}

function challenge(request: Request, requirements: PaymentRequirements, wallet: string) {
  const paymentRequired = {
    x402Version: 2,
    error: "payment_required",
    resource: { url: new URL(request.url).origin + "/paid", description: "Ordra paid demo resource", mimeType: "application/json" },
    accepts: [requirements],
  };
  return { paymentRequired, body: { payer_must_be: wallet, accepts: [requirements] } };
}

function paymentSummary(result: GatewayResult) {
  const p = result.record.payment;
  const tx = p?.settle?.transaction ?? "";
  return {
    transaction: tx,
    payer: p?.verify?.payer,
    amount: p?.requirements?.amount,
    asset: p?.requirements?.asset,
    ...(/^[0-9a-f]{64}$/.test(tx) ? { explorer: `https://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash=${tx}` } : {}),
  };
}

async function supported(deps: PaidDeps): Promise<FacilitatorOutcome<SupportedResponse>> {
  const hit = deps.supportedCache.get("supported");
  if (hit) return hit;
  const r = await deps.facilitator!.supported();
  deps.supportedCache.set("supported", r, r.kind === "ok" ? SUPPORTED_TTL_MS : deps.gateway.failureTtlMs);
  return r;
}
