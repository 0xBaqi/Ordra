// x402 payment plumbing for /paid. The route logic lives in paid.ts; this file holds
// the config, the facilitator behind an interface (tests use a mock), and the
// PaymentRequirements builder.
//
// The facilitator is a separate Node service (it needs gRPC). Ordra trusts its verify()
// answer, in particular `payer`, so it must be a facilitator WE run.
import { HTTPFacilitatorClient } from "@x402/core/http";
import type { PaymentPayload, PaymentRequirements, SettleResponse, SupportedResponse, VerifyResponse } from "@x402/core/types";
import { ExactConcordiumScheme } from "@x402/concordium/exact/server";

/** CONCORDIUM_TESTNET_CAIP2 from @x402/concordium 2.33.0. Rule 1: testnet only. */
export const TESTNET_CAIP2 = "ccd:4221332d34e1694168c2a0c0b3fd0f27";
// Same check as CONCORDIUM_ADDRESS_REGEX in @x402/concordium (base58, 45-55 chars).
const ACCOUNT_RE = /^[1-9A-HJ-NP-Za-km-z]{45,55}$/;

export interface PaymentConfig {
  network: typeof TESTNET_CAIP2;
  payTo: string; // Ordra's receiving account
  amountMicroCcd: string; // atomic units, CCD only
  maxTimeoutSeconds: number;
}

export type ConfigResult = { ok: true; config: PaymentConfig } | { ok: false; detail: string };

/** Validate the x402 env vars. Anything wrong means /paid answers payment_unconfigured. */
export function paymentConfigFrom(env: {
  X402_NETWORK?: string;
  X402_PAY_TO?: string;
  X402_PRICE_MICROCCD?: string;
}): ConfigResult {
  const network = env.X402_NETWORK || TESTNET_CAIP2;
  if (network !== TESTNET_CAIP2) return { ok: false, detail: `X402_NETWORK must be testnet (${TESTNET_CAIP2})` };
  const payTo = env.X402_PAY_TO?.trim() ?? "";
  if (!ACCOUNT_RE.test(payTo)) return { ok: false, detail: "X402_PAY_TO is not set to a Concordium account address" };
  const amount = env.X402_PRICE_MICROCCD?.trim() || "100000"; // 0.1 CCD
  if (!/^[1-9][0-9]{0,15}$/.test(amount)) return { ok: false, detail: "X402_PRICE_MICROCCD must be a positive integer (microCCD)" };
  return { ok: true, config: { network: TESTNET_CAIP2, payTo, amountMicroCcd: amount, maxTimeoutSeconds: 300 } };
}

/** Never throws. `unavailable` = we got no usable answer (down, timeout, garbage). */
export type FacilitatorOutcome<T> = { kind: "ok"; data: T } | { kind: "unavailable"; detail: string };

export interface Facilitator {
  supported(): Promise<FacilitatorOutcome<SupportedResponse>>;
  verify(payload: PaymentPayload, requirements: PaymentRequirements): Promise<FacilitatorOutcome<VerifyResponse>>;
  settle(payload: PaymentPayload, requirements: PaymentRequirements): Promise<FacilitatorOutcome<SettleResponse>>;
}

/** Adapter over @x402/core's HTTP client. */
export class HttpFacilitator implements Facilitator {
  private readonly client: HTTPFacilitatorClient;

  /** token: shared secret; the facilitator refuses calls without it. */
  constructor(url: string, timeoutMs: number, token: string) {
    const auth = { authorization: `Bearer ${token}` };
    this.client = new HTTPFacilitatorClient({
      url,
      timeoutMs,
      createAuthHeaders: async () => ({ verify: auth, settle: auth, supported: auth }),
    });
  }

  supported() {
    return this.call(() => this.client.getSupported(), (d) => Array.isArray(d?.kinds));
  }

  verify(payload: PaymentPayload, requirements: PaymentRequirements) {
    return this.call(() => this.client.verify(payload, requirements), (d) => typeof d?.isValid === "boolean");
  }

  settle(payload: PaymentPayload, requirements: PaymentRequirements) {
    return this.call(() => this.client.settle(payload, requirements), (d) => typeof d?.success === "boolean");
  }

  private async call<T>(fn: () => Promise<T>, valid: (d: any) => boolean): Promise<FacilitatorOutcome<T>> {
    try {
      const data = await fn();
      return valid(data) ? { kind: "ok", data } : { kind: "unavailable", detail: "facilitator reply has an unexpected shape" };
    } catch (err: any) {
      // VerifyError / SettleError carry a well-formed negative answer (non-2xx with a body).
      if (err?.name === "VerifyError" || err?.name === "SettleError") {
        const data = err.name === "VerifyError"
          ? { isValid: false, invalidReason: err.invalidReason, invalidMessage: err.invalidMessage, payer: err.payer }
          : { success: false, errorReason: err.errorReason, errorMessage: err.errorMessage, payer: err.payer, transaction: err.transaction ?? "", network: err.network };
        if (valid(data)) return { kind: "ok", data: data as T };
      }
      return { kind: "unavailable", detail: err instanceof Error ? `${err.name}: ${err.message}`.slice(0, 300) : String(err) };
    }
  }
}

const scheme = new ExactConcordiumScheme();

/**
 * Build our PaymentRequirements from config + the facilitator's /supported answer.
 * The facilitator announces its sponsor account (feePayer) there; the client must name it.
 */
export async function buildRequirements(
  config: PaymentConfig,
  supported: SupportedResponse,
): Promise<{ ok: true; requirements: PaymentRequirements } | { ok: false; detail: string }> {
  const kind = supported.kinds.find((k) => k.x402Version === 2 && k.scheme === "exact" && k.network === config.network);
  if (!kind) return { ok: false, detail: `facilitator does not support exact on ${config.network}` };
  try {
    const price = await scheme.parsePrice({ amount: config.amountMicroCcd, asset: "CCD" }, config.network);
    const base: PaymentRequirements = {
      scheme: "exact",
      network: config.network,
      asset: price.asset,
      amount: price.amount,
      payTo: config.payTo,
      maxTimeoutSeconds: config.maxTimeoutSeconds,
      extra: { ...(price.extra ?? {}) },
    };
    const requirements = await scheme.enhancePaymentRequirements(base, kind, []);
    if (typeof requirements.extra?.feePayer !== "string" || !requirements.extra.feePayer) {
      return { ok: false, detail: "facilitator announced no feePayer (sponsor account)" };
    }
    return { ok: true, requirements };
  } catch (err) {
    return { ok: false, detail: `could not build requirements: ${err instanceof Error ? err.message : String(err)}` };
  }
}
