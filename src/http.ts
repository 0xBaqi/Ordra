// Shared HTTP helpers for the Worker routes.
import type { ReasonCode } from "./policy";

// 401: bad request credential. 503: transient, try again. 403: policy says no.
// 402: x402 says pay (or the payment didn't go through).
export function statusFor(reason: ReasonCode | null, retryable: boolean): number {
  switch (reason) {
    case "invalid_token":
      return 401;
    case "payment_required":
    case "payment_invalid":
    case "payment_failed":
      return 402;
    case "registry_unavailable":
    case "registry_malformed":
    case "audit_unavailable":
    case "payment_unconfigured":
    case "facilitator_unavailable":
      return 503;
    case "card_unreachable":
      return retryable ? 503 : 403; // host down: retry; card URL 404: permanent
    default:
      return 403;
  }
}

export function json(body: unknown, status: number, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });
}

export function num(v: string | undefined, fallback: number): number {
  const n = Number(v);
  return v !== undefined && v !== "" && Number.isFinite(n) && n >= 0 ? n : fallback;
}
