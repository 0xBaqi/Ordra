// Ordra Worker entry point.
//   GET /protected  demo resource, gated on X-Agent-Token
//   GET /audit      recent decisions, newest first (?limit=1..100)
//   GET /audit/verify  walk the hash chain; 200 {ok:true,head_hash} or 409 with the first break
//   GET /paid       x402: badge + payment from the agent's own registry wallet (see paid.ts)
//   GET /paid/status   is the facilitator reachable? (for the try page; not audited)
import { ChainAuditStore, KvAuditStore, MemoryAuditStore, type AuditStore, type ChainRpc, type KvLike } from "./audit";
export { AuditChain } from "./audit-chain-do";
import { TtlCache } from "./cache";
import { checkAgent, type CachedOutcome, type GatewayDeps } from "./gateway";
import { POLICY_VERSION } from "./policy";
import { json, num, statusFor } from "./http";
import { handlePaid, paidStatus, type PaidDeps } from "./paid";
import { HttpFacilitator, paymentConfigFrom, type FacilitatorOutcome } from "./payment";
import { McpRegistryClient } from "./registry";
import type { SupportedResponse } from "@x402/core/types";

export interface Env {
  AUDIT_CHAIN?: DurableObjectNamespace; // hash-chained audit log (preferred)
  AUDIT?: KvLike; // KV namespace binding; used when AUDIT_CHAIN is absent; in-memory fallback after that
  REGISTRY_URL?: string;
  NETWORK?: string;
  REGISTRY_CONTRACT?: string;
  CACHE_TTL_SECONDS?: string;
  FAILURE_CACHE_TTL_SECONDS?: string;
  REGISTRY_TIMEOUT_MS?: string;
  AUDIT_RETENTION_SECONDS?: string;
  // x402 (/paid). Unset FACILITATOR_URL or X402_PAY_TO = /paid answers payment_unconfigured.
  FACILITATOR_URL?: string;
  FACILITATOR_TOKEN?: string; // secret (wrangler secret put), shared with the facilitator
  FACILITATOR_TIMEOUT_MS?: string; // per facilitator call; settle waits for finality (~10 s)
  X402_NETWORK?: string;
  X402_PAY_TO?: string;
  X402_PRICE_MICROCCD?: string;
}

// Module scope = per isolate. Survives between requests on the same isolate.
const cache = new TtlCache<CachedOutcome>();
const memoryAudit = new MemoryAuditStore();
const supportedCache = new TtlCache<FacilitatorOutcome<SupportedResponse>>();

export function paidDepsFromEnv(env: Env, gateway: GatewayDeps): PaidDeps {
  const url = env.FACILITATOR_URL?.trim();
  const token = env.FACILITATOR_TOKEN?.trim() ?? "";
  const config = paymentConfigFrom(env);
  return {
    gateway,
    // Fail closed: a facilitator URL without its token is a misconfiguration, not an open door.
    config: url && token.length < 32 ? { ok: false, detail: "FACILITATOR_TOKEN is missing or shorter than 32 characters" } : config,
    facilitator: url ? new HttpFacilitator(url.replace(/\/$/, ""), num(env.FACILITATOR_TIMEOUT_MS, 70_000), token) : null,
    supportedCache,
  };
}

export function depsFromEnv(env: Env): GatewayDeps {
  const failureTtl = Math.min(num(env.FAILURE_CACHE_TTL_SECONDS, 5), 5); // never cache failures > 5s
  const audit: AuditStore = env.AUDIT_CHAIN
    ? new ChainAuditStore(env.AUDIT_CHAIN.get(env.AUDIT_CHAIN.idFromName("ordra-main")) as unknown as ChainRpc)
    : env.AUDIT
      ? new KvAuditStore(env.AUDIT, num(env.AUDIT_RETENTION_SECONDS, 0) || undefined)
      : memoryAudit;
  return {
    registry: new McpRegistryClient({
      baseUrl: env.REGISTRY_URL || "https://agent-registry-mcp.concordium.com",
      network: env.NETWORK || "testnet",
      timeoutMs: num(env.REGISTRY_TIMEOUT_MS, 10_000),
    }),
    audit,
    cache,
    trust: { network: env.NETWORK || "testnet", registryContract: env.REGISTRY_CONTRACT || "12802,0" },
    cacheTtlMs: num(env.CACHE_TTL_SECONDS, 60) * 1000,
    failureTtlMs: failureTtl * 1000,
    now: Date.now,
    newId: () => crypto.randomUUID(),
  };
}

export async function handle(request: Request, deps: GatewayDeps, paid?: PaidDeps): Promise<Response> {
  const url = new URL(request.url);
  if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405, { allow: "GET" });

  if (url.pathname === "/paid" && paid) return handlePaid(request, paid);
  if (url.pathname === "/paid/status" && paid) return paidStatus(paid);

  if (url.pathname === "/protected") {
    const result = await checkAgent(request.headers.get("x-agent-token"), { method: request.method, path: url.pathname }, deps);
    const base = {
      decision: result.decision,
      reason: result.reason,
      retryable: result.retryable,
      policy_version: POLICY_VERSION,
      audit_id: result.record.id,
    };
    if (result.decision === "allow") {
      const data = result.record.registry.data;
      return json({
        ...base,
        agent: { token_address: data?.token_address, token_id: data?.token_id, owner_account: data?.on_chain?.owner_account },
        resource: "Access granted. This is the protected demo resource.",
      }, 200);
    }
    const status = statusFor(result.reason, result.retryable);
    const headers: Record<string, string> = status === 503 && result.retryable ? { "retry-after": String(Math.max(1, deps.failureTtlMs / 1000)) } : {};
    return json({ ...base, ...(result.detail ? { detail: result.detail } : {}) }, status, headers);
  }

  if (url.pathname === "/audit") {
    const limit = Math.min(Math.max(Math.trunc(num(url.searchParams.get("limit") ?? undefined, 20)), 1), 100);
    try {
      return json({ records: await deps.audit.recent(limit) }, 200);
    } catch {
      return json({ error: "audit_unavailable" }, 503);
    }
  }

  if (url.pathname === "/audit/verify") {
    if (!deps.audit.verify) return json({ error: "verify_unsupported", detail: "audit store has no hash chain" }, 501);
    try {
      const result = await deps.audit.verify();
      return json(result, result.ok ? 200 : 409);
    } catch {
      return json({ error: "audit_unavailable" }, 503);
    }
  }

  return json({ error: "no_route" }, 404);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const deps = depsFromEnv(env);
    return handle(request, deps, paidDepsFromEnv(env, deps));
  },
};
