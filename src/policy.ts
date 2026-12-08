// Pure policy: registry outcome in, decision out. No I/O.
import type { RegistryOutcome } from "./registry";

// Bump when the rules below change. Stored in every audit record.
// .1: upstream chain-RPC failure is registry_unavailable, not not_found
// .2: adds the /paid (x402) reason codes
export const POLICY_VERSION = "2026-12-07.2";

export type ReasonCode =
  | "invalid_token" // header missing or not a base58 token address
  | "untrusted_registry" // badge is not from the configured network + CIS-8004 contract
  | "not_found"
  | "revoked"
  | "card_missing" // no agent_uri on chain
  | "card_unreachable" // agent card could not be fetched
  | "hash_mismatch" // card fetched, SHA-256 differs from on-chain metadata_hash
  | "badge_missing" // card has no Concordium badge
  | "badge_invalid" // badge present but fails other checks (e.g. names another token)
  | "registry_unavailable"
  | "registry_malformed"
  | "audit_unavailable" // decision could not be written to the audit log
  // /paid only. Checked after the badge allows, in this order:
  | "wallet_unset" // registry has no payment wallet for this agent, so no payer can match
  | "payment_unconfigured" // this deployment has no valid x402 config
  | "facilitator_unavailable" // facilitator unreachable or doesn't support our network
  | "payment_required" // no PAYMENT-SIGNATURE header: answer 402 with requirements
  | "payment_invalid" // header unreadable, or the facilitator's verify() said no
  | "payer_not_agent_wallet" // verified payer is not the agent's registry wallet (checked before settle)
  | "payment_failed"; // settle() failed: nothing granted

export interface Decision {
  decision: "allow" | "deny";
  reason: ReasonCode | null;
  retryable: boolean;
  detail?: string;
}

export interface TrustConfig {
  network: string; // e.g. "testnet"
  registryContract: string; // CIS-8004 contract as "index,subindex", e.g. "12802,0"
}

const deny = (reason: ReasonCode, retryable = false, detail?: string): Decision => ({
  decision: "deny",
  reason,
  retryable,
  ...(detail ? { detail } : {}),
});

// Root-cause order agreed with the owner. Each check must be explicitly
// true to continue; false denies with that reason; anything else
// (missing/odd) means we can't trust the response, so fail closed.
const ORDERED_CHECKS = [
  ["on_chain_agent_found", "not_found"],
  ["status_active", "revoked"],
  ["has_agent_uri", "card_missing"],
  ["card_fetched", "card_unreachable"],
  ["hash_matches_on_chain", "hash_mismatch"],
  ["badge_present", "badge_missing"],
] as const;

export function evaluate(outcome: RegistryOutcome, trust: TrustConfig): Decision {
  if (outcome.kind === "unavailable") return deny("registry_unavailable", true, outcome.detail);
  if (outcome.kind === "malformed") return deny("registry_malformed", false, outcome.detail);

  const d = outcome.data;
  const c = d.checks;

  // check_badge resolves the network from the token's contract and ignores
  // our `network` argument, so we must check the trust anchor ourselves.
  if (c.contract_is_registry === false) return deny("untrusted_registry", false, "contract is not a registry the service knows");
  if (d.network !== trust.network) return deny("untrusted_registry", false, `badge is on ${d.network ?? "unknown"}, expected ${trust.network}`);
  const contract = d.expected?.contracts.cis8004;
  if (contract !== trust.registryContract) {
    return deny("untrusted_registry", false, `registry contract ${contract ?? "unknown"}, expected ${trust.registryContract}`);
  }

  for (const [key, reason] of ORDERED_CHECKS) {
    const v = c[key];
    if (v === true) continue;
    if (v === false) {
      if (reason === "not_found" && !isGenuineNotFound(d.issues)) {
        // The registry couldn't reach its own chain node (seen 2026-12-07: upstream 429).
        // That is an outage, not an answer. Still deny, but retryable and short-cached.
        const msg = d.issues.find((i) => i.field === "on_chain")?.message ?? "on-chain lookup failed";
        return deny("registry_unavailable", true, `registry upstream: ${msg.slice(0, 200)}`);
      }
      if (reason === "card_unreachable") {
        // No HTTP status = host down / timeout: worth retrying. 4xx = card gone.
        const s = d.http_status;
        const retryable = s == null || s >= 500 || s === 408 || s === 429;
        return deny(reason, retryable, s == null ? "card host did not respond" : `card URL returned HTTP ${s}`);
      }
      return deny(reason);
    }
    return deny("registry_malformed", false, `check ${key} missing from response`);
  }

  const hasErrorIssue = d.issues.some((i) => i.severity === "error");
  if (!d.badge_valid || hasErrorIssue) {
    const first = d.issues.find((i) => i.severity === "error");
    return deny("badge_invalid", false, first?.message);
  }
  return { decision: "allow", reason: null, retryable: false };
}

// A real miss says exactly this (tests/fixtures/check_badge/not_found.json). Anything else
// with on_chain_agent_found:false (e.g. "on-chain lookup failed: chain RPC failed ...") is an
// outage. If the registry ever rewords the miss, we deny as registry_unavailable: still closed.
function isGenuineNotFound(issues: { field?: string; message: string }[]): boolean {
  return issues.some((i) => i.field === "on_chain" && i.message.startsWith("no CIS-8004 record found"));
}
