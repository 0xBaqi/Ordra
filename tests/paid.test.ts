// /paid (x402). Registry replies are REAL recorded fixtures (check_badge/, get_agent_wallet/).
// Everything on the payment side is SYNTHETIC: the facilitator is a mock, payment payloads are
// placeholder objects, and transaction ids are labelled strings, not real hashes, unless noted.
// The account addresses used for payTo / feePayer are real testnet accounts taken from the
// recorded fixtures, used here only as well-formed addresses.
import { afterEach, describe, expect, it, vi } from "vitest";
import { decodePaymentRequiredHeader, decodePaymentResponseHeader, encodePaymentSignatureHeader } from "@x402/core/http";
import type { PaymentPayload, PaymentRequirements, SettleResponse, SupportedResponse, VerifyResponse } from "@x402/core/types";
import { MemoryAuditStore, type AuditRecord } from "../src/audit";
import { TtlCache } from "../src/cache";
import { handle } from "../src/index";
import type { PaidDeps } from "../src/paid";
import { HttpFacilitator, paymentConfigFrom, TESTNET_CAIP2, type Facilitator, type FacilitatorOutcome } from "../src/payment";
import { McpRegistryClient } from "../src/registry";
import { fixture, makeDeps, tokenOf, type FixtureName } from "./helpers";
import { readFileSync } from "node:fs";

const TOKEN = tokenOf("valid"); // token 1449
const WALLET_1449 = "4Vrg5rkHN7m2STNTgYAqrxHE1jMAhkeZZ3rfifmtattD9PE5dK"; // recorded in get_agent_wallet/valid_set.json
const PAY_TO = "3fnYqbEn3uBknLFzwpgNn88g5oSU46AVA3Vxfesttaz318eR1B"; // real testnet account (Agent A owner)
const FEE_PAYER = "4WBJM9RyoYQiwtjB1YxdqJAF1SMVyUao7KjA6fMbQKAUKarpkk"; // real testnet account (token 1468 wallet)
const OTHER = "3dt3UMPzRASZndjmKpSWgCP2HhmoxZrgs8FDPtZjNHZzj13hhB"; // real testnet account (token 15 wallet)
const SYNTHETIC_TX = "SYNTHETIC-TX-not-on-chain";
const TOKEN32 = "synthetic-test-token-0123456789abcdef";

type WalletFixture = "valid_set" | "agent_a_set" | "no_agent_null";
const walletFixture = (name: WalletFixture) =>
  JSON.parse(readFileSync(new URL(`./fixtures/get_agent_wallet/${name}.json`, import.meta.url), "utf8")).response;

/** Registry fetch that answers by tool name. */
function registryFetch(badge: FixtureName, wallet: WalletFixture | (() => Response)) {
  const calls: string[] = [];
  const fn = (async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    calls.push(body.params.name);
    if (body.params.name === "check_badge") return new Response(JSON.stringify(fixture(badge).response));
    if (body.params.name === "get_agent_wallet") {
      expect(body.params.arguments).toEqual({ token_id: "1449", network: "testnet" });
      return typeof wallet === "function" ? wallet() : new Response(JSON.stringify(walletFixture(wallet)));
    }
    throw new Error(`unexpected tool ${body.params.name}`);
  }) as typeof fetch;
  return { fetch: fn, calls };
}

// SYNTHETIC facilitator. Records what it was asked.
function mockFacilitator(opts: {
  supported?: FacilitatorOutcome<SupportedResponse>;
  verify?: FacilitatorOutcome<VerifyResponse>;
  settle?: FacilitatorOutcome<SettleResponse>;
} = {}) {
  const seen = { verify: [] as PaymentRequirements[], settle: [] as PaymentRequirements[], supported: 0 };
  const f: Facilitator = {
    async supported() {
      seen.supported++;
      return opts.supported ?? { kind: "ok", data: { kinds: [{ x402Version: 2, scheme: "exact", network: TESTNET_CAIP2, extra: { feePayer: FEE_PAYER } }], extensions: [], signers: {} } };
    },
    async verify(_p, r) {
      seen.verify.push(r);
      return opts.verify ?? { kind: "ok", data: { isValid: true, payer: WALLET_1449 } };
    },
    async settle(_p, r) {
      seen.settle.push(r);
      return opts.settle ?? { kind: "ok", data: { success: true, transaction: SYNTHETIC_TX, network: TESTNET_CAIP2, payer: WALLET_1449 } };
    },
  };
  return { f, seen };
}

function setup(o: { badge?: FixtureName; wallet?: WalletFixture | (() => Response); fac?: ReturnType<typeof mockFacilitator> | null; env?: Record<string, string>; audit?: MemoryAuditStore } = {}) {
  const reg = registryFetch(o.badge ?? "valid", o.wallet ?? "valid_set");
  const audit = o.audit ?? new MemoryAuditStore();
  const { deps, clock } = makeDeps({ fetch: reg.fetch, audit });
  const fac = o.fac === undefined ? mockFacilitator() : o.fac;
  const paid: PaidDeps = {
    gateway: deps,
    config: paymentConfigFrom(o.env ?? { X402_PAY_TO: PAY_TO, X402_PRICE_MICROCCD: "100000" }),
    facilitator: fac?.f ?? null,
    supportedCache: new TtlCache(() => clock.t),
  };
  return { paid, reg, fac, audit, clock };
}

// SYNTHETIC payment payload: shape only, nothing a real facilitator would accept.
function paymentHeader(accepted: Partial<PaymentRequirements> = {}) {
  const payload: PaymentPayload = {
    x402Version: 2,
    accepted: { scheme: "exact", network: TESTNET_CAIP2, asset: "CCD", amount: "100000", payTo: PAY_TO, maxTimeoutSeconds: 300, extra: { feePayer: FEE_PAYER }, ...accepted },
    payload: { synthetic: true, signedTransaction: {}, sender: WALLET_1449 },
  };
  return encodePaymentSignatureHeader(payload);
}

async function call(paid: PaidDeps, path = "/paid", headers: Record<string, string> = { "x-agent-token": TOKEN }) {
  const res = await handle(new Request(`https://ordra.test${path}`, { headers }), paid.gateway, paid);
  return { res, body: (await res.json()) as Record<string, any> };
}

const lastRecord = async (audit: MemoryAuditStore) => (await audit.recent(1))[0] as AuditRecord;

describe("/paid: badge comes first", () => {
  it("a revoked badge is denied before any wallet lookup or payment", async () => {
    const { paid, reg, fac, audit } = setup({ badge: "revoked" });
    const { res, body } = await call(paid, "/paid", { "x-agent-token": tokenOf("revoked") });
    expect(res.status).toBe(403);
    expect(body.reason).toBe("revoked");
    expect(reg.calls).toEqual(["check_badge"]);
    expect(fac!.seen.supported).toBe(0);
    expect((await lastRecord(audit)).payment).toBeUndefined();
  });

  it("invalid_token is still 401", async () => {
    const { paid } = setup();
    expect((await call(paid, "/paid", {})).res.status).toBe(401);
  });
});

describe("/paid: agent wallet", () => {
  it("wallet unset -> wallet_unset, no payment challenge", async () => {
    // Pairing is synthetic: a valid badge with the recorded null-wallet reply.
    const { paid, fac } = setup({ wallet: "no_agent_null" });
    const { res, body } = await call(paid);
    expect(res.status).toBe(403);
    expect(body.reason).toBe("wallet_unset");
    expect(fac!.seen.supported).toBe(0);
  });

  it("wallet lookup down -> registry_unavailable (fail closed)", async () => {
    const { paid } = setup({ wallet: () => new Response("down", { status: 502 }) });
    const { res, body } = await call(paid);
    expect(res.status).toBe(503);
    expect(body).toMatchObject({ reason: "registry_unavailable", retryable: true });
  });

  it("wallet reply without agent_wallet -> registry_malformed", async () => {
    const synthetic = () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "{}" }], isError: false } }));
    const { paid } = setup({ wallet: synthetic });
    expect((await call(paid)).body.reason).toBe("registry_malformed");
  });
});

describe("/paid: configuration and facilitator", () => {
  it("no X402_PAY_TO -> payment_unconfigured", async () => {
    const { paid } = setup({ env: {} });
    const { res, body } = await call(paid);
    expect(res.status).toBe(503);
    expect(body).toMatchObject({ reason: "payment_unconfigured", retryable: false });
  });

  it("no facilitator -> payment_unconfigured", async () => {
    const { paid } = setup({ fac: null });
    expect((await call(paid)).body.reason).toBe("payment_unconfigured");
  });

  it("facilitator offline -> facilitator_unavailable, retryable, with Retry-After", async () => {
    const fac = mockFacilitator({ supported: { kind: "unavailable", detail: "TypeError: fetch failed" } });
    const { paid } = setup({ fac });
    const { res, body } = await call(paid);
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("5");
    expect(body).toMatchObject({ reason: "facilitator_unavailable", retryable: true });
    expect(body.detail).toContain("facilitator offline");
  });

  it("facilitator without our network -> facilitator_unavailable", async () => {
    const fac = mockFacilitator({ supported: { kind: "ok", data: { kinds: [{ x402Version: 2, scheme: "exact", network: "ccd:9dd9ca4d19e9393877d2c44b70f89acb", extra: { feePayer: FEE_PAYER } }], extensions: [], signers: {} } } });
    const { paid } = setup({ fac });
    expect((await call(paid)).body.reason).toBe("facilitator_unavailable");
  });

  it("an offline answer is cached for at most 5 s", async () => {
    const fac = mockFacilitator({ supported: { kind: "unavailable", detail: "down" } });
    const { paid, clock } = setup({ fac });
    await call(paid);
    await call(paid);
    expect(fac.seen.supported).toBe(1);
    clock.t += 5_001;
    await call(paid);
    expect(fac.seen.supported).toBe(2);
  });
});

describe("/paid: 402 challenge", () => {
  it("no PAYMENT-SIGNATURE -> 402 with CCD requirements naming the sponsor and the required payer", async () => {
    const { paid, fac, audit } = setup();
    const { res, body } = await call(paid);
    expect(res.status).toBe(402);
    expect(body).toMatchObject({ decision: "deny", reason: "payment_required", payer_must_be: WALLET_1449 });
    const pr = decodePaymentRequiredHeader(res.headers.get("payment-required")!);
    expect(pr.x402Version).toBe(2);
    expect(pr.accepts[0]).toMatchObject({ scheme: "exact", network: TESTNET_CAIP2, asset: "CCD", amount: "100000", payTo: PAY_TO, extra: { feePayer: FEE_PAYER } });
    expect(fac!.seen.verify).toHaveLength(0);
    const rec = await lastRecord(audit);
    expect(rec.reason).toBe("payment_required");
    expect(rec.payment).toMatchObject({ agent_wallet: WALLET_1449, requirements: { fee_payer: FEE_PAYER, pay_to: PAY_TO }, verify: null, settle: null });
  });

  it("garbage header -> payment_invalid, facilitator not asked", async () => {
    const { paid, fac } = setup();
    const { res, body } = await call(paid, "/paid", { "x-agent-token": TOKEN, "payment-signature": "%%%not-base64" });
    expect(res.status).toBe(402);
    expect(body.reason).toBe("payment_invalid");
    expect(fac!.seen.verify).toHaveLength(0);
  });
});

describe("/paid: verify, payer check, settle", () => {
  it("happy path: payer is the agent wallet -> settle -> allow + PAYMENT-RESPONSE + audit", async () => {
    const { paid, fac, audit } = setup();
    const { res, body } = await call(paid, "/paid", { "x-agent-token": TOKEN, "payment-signature": paymentHeader() });
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ decision: "allow", reason: null, payment: { transaction: SYNTHETIC_TX, payer: WALLET_1449, amount: "100000", asset: "CCD" } });
    expect(body.payment.explorer).toBeUndefined(); // synthetic id is not a 64-hex hash
    expect(decodePaymentResponseHeader(res.headers.get("payment-response")!)).toMatchObject({ success: true, transaction: SYNTHETIC_TX });
    expect(fac!.seen.settle).toHaveLength(1);
    const rec = await lastRecord(audit);
    expect(rec).toMatchObject({ decision: "allow", request: { path: "/paid" }, payment: { verify: { is_valid: true, payer: WALLET_1449 }, settle: { success: true, transaction: SYNTHETIC_TX } } });
    expect(rec.registry.data?.issues).toBeDefined(); // full check_badge result still stored
  });

  it("THE check: a valid payment from another account is denied BEFORE settle (no money moves)", async () => {
    const fac = mockFacilitator({ verify: { kind: "ok", data: { isValid: true, payer: OTHER } } });
    const { paid, audit } = setup({ fac });
    const { res, body } = await call(paid, "/paid", { "x-agent-token": TOKEN, "payment-signature": paymentHeader() });
    expect(res.status).toBe(403);
    expect(body.reason).toBe("payer_not_agent_wallet");
    expect(body.detail).toContain(OTHER);
    expect(fac.seen.settle).toHaveLength(0);
    expect((await lastRecord(audit)).payment?.settle).toBeNull();
  });

  it("verify always gets OUR requirements, not the client's `accepted` copy", async () => {
    const { paid, fac } = setup();
    await call(paid, "/paid", { "x-agent-token": TOKEN, "payment-signature": paymentHeader({ amount: "1", payTo: OTHER }) });
    expect(fac!.seen.verify[0]).toMatchObject({ amount: "100000", payTo: PAY_TO });
    expect(fac!.seen.settle[0]).toMatchObject({ amount: "100000", payTo: PAY_TO });
  });

  it("verify says invalid -> payment_invalid with the facilitator's reason, no settle", async () => {
    const fac = mockFacilitator({ verify: { kind: "ok", data: { isValid: false, invalidReason: "invalid_sender_signature", payer: WALLET_1449 } } });
    const { paid } = setup({ fac });
    const { res, body } = await call(paid, "/paid", { "x-agent-token": TOKEN, "payment-signature": paymentHeader() });
    expect(res.status).toBe(402);
    expect(body).toMatchObject({ reason: "payment_invalid", detail: "invalid_sender_signature" });
    expect(fac.seen.settle).toHaveLength(0);
  });

  it("verify valid but no payer -> payment_invalid (never allow on uncertainty)", async () => {
    const fac = mockFacilitator({ verify: { kind: "ok", data: { isValid: true } } });
    const { paid } = setup({ fac });
    expect((await call(paid, "/paid", { "x-agent-token": TOKEN, "payment-signature": paymentHeader() })).body.reason).toBe("payment_invalid");
    expect(fac.seen.settle).toHaveLength(0);
  });

  it("verify unreachable -> facilitator_unavailable", async () => {
    const fac = mockFacilitator({ verify: { kind: "unavailable", detail: "timeout" } });
    const { paid } = setup({ fac });
    expect((await call(paid, "/paid", { "x-agent-token": TOKEN, "payment-signature": paymentHeader() })).body.reason).toBe("facilitator_unavailable");
  });

  it("settle fails -> payment_failed, not granted", async () => {
    const fac = mockFacilitator({ settle: { kind: "ok", data: { success: false, errorReason: "finalization_timeout", transaction: SYNTHETIC_TX, network: TESTNET_CAIP2 } } });
    const { paid, audit } = setup({ fac });
    const { res, body } = await call(paid, "/paid", { "x-agent-token": TOKEN, "payment-signature": paymentHeader() });
    expect(res.status).toBe(402);
    expect(body).toMatchObject({ decision: "deny", reason: "payment_failed", detail: "finalization_timeout" });
    expect((await lastRecord(audit)).payment?.settle).toMatchObject({ success: false, error_reason: "finalization_timeout" });
  });

  it("settle doesn't answer -> payment_failed, retryable, outcome unknown", async () => {
    const fac = mockFacilitator({ settle: { kind: "unavailable", detail: "TimeoutError" } });
    const { paid } = setup({ fac });
    const { body } = await call(paid, "/paid", { "x-agent-token": TOKEN, "payment-signature": paymentHeader() });
    expect(body).toMatchObject({ reason: "payment_failed", retryable: true });
    expect(body.detail).toContain("outcome unknown");
  });

  it("settled payer differs from the wallet -> denied", async () => {
    const fac = mockFacilitator({ settle: { kind: "ok", data: { success: true, transaction: SYNTHETIC_TX, network: TESTNET_CAIP2, payer: OTHER } } });
    const { paid } = setup({ fac });
    expect((await call(paid, "/paid", { "x-agent-token": TOKEN, "payment-signature": paymentHeader() })).body.reason).toBe("payer_not_agent_wallet");
  });

  it("settled but the audit write fails -> audit_unavailable, and the payer still gets the tx id", async () => {
    const audit = new MemoryAuditStore();
    audit.write = async () => { throw new Error("synthetic audit outage"); };
    const { paid } = setup({ audit });
    const { res, body } = await call(paid, "/paid", { "x-agent-token": TOKEN, "payment-signature": paymentHeader() });
    expect(res.status).toBe(503);
    expect(body.reason).toBe("audit_unavailable");
    expect(body.payment.transaction).toBe(SYNTHETIC_TX);
  });

  it("a 64-hex transaction gets a CCDScan link", async () => {
    // Real hash of the 2026-12-06 setAgentURI tx (README), reused only as a format sample. It is NOT a payment.
    const hash = "e9fa206558845fcf2d73fdc009d4ced9f0381dd9841116ca9532363ae5b70adc";
    const fac = mockFacilitator({ settle: { kind: "ok", data: { success: true, transaction: hash, network: TESTNET_CAIP2, payer: WALLET_1449 } } });
    const { paid } = setup({ fac });
    const { body } = await call(paid, "/paid", { "x-agent-token": TOKEN, "payment-signature": paymentHeader() });
    expect(body.payment.explorer).toBe(`https://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash=${hash}`);
  });
});

describe("/paid/status", () => {
  it("online", async () => {
    const { paid } = setup();
    const { body } = await call(paid, "/paid/status", {});
    expect(body).toMatchObject({ facilitator: "online", fee_payer: FEE_PAYER, network: TESTNET_CAIP2, pay_to: PAY_TO, price: { amount: "100000", asset: "CCD" } });
  });
  it("offline", async () => {
    const { paid } = setup({ fac: mockFacilitator({ supported: { kind: "unavailable", detail: "HTTP 530" } }) });
    expect((await call(paid, "/paid/status", {})).body).toMatchObject({ facilitator: "offline", detail: "HTTP 530" });
  });
  it("unconfigured", async () => {
    const { paid } = setup({ fac: null });
    expect((await call(paid, "/paid/status", {})).body.facilitator).toBe("unconfigured");
  });
});

describe("paidDepsFromEnv", () => {
  it("a facilitator URL without a token is payment_unconfigured (fail closed)", async () => {
    const { paidDepsFromEnv } = await import("../src/index");
    const { deps } = makeDeps({ fetch: registryFetch("valid", "valid_set").fetch });
    const p = paidDepsFromEnv({ FACILITATOR_URL: "https://fac.test", X402_PAY_TO: PAY_TO } as any, deps);
    expect(p.config).toMatchObject({ ok: false, detail: expect.stringContaining("FACILITATOR_TOKEN") });
  });
});

describe("paymentConfigFrom", () => {
  it("rejects mainnet (rule 1: testnet only)", () => {
    expect(paymentConfigFrom({ X402_PAY_TO: PAY_TO, X402_NETWORK: "ccd:9dd9ca4d19e9393877d2c44b70f89acb" }).ok).toBe(false);
  });
  it("rejects a missing or malformed payTo and a bad price", () => {
    expect(paymentConfigFrom({}).ok).toBe(false);
    expect(paymentConfigFrom({ X402_PAY_TO: "not-an-account" }).ok).toBe(false);
    expect(paymentConfigFrom({ X402_PAY_TO: PAY_TO, X402_PRICE_MICROCCD: "0.5" }).ok).toBe(false);
    expect(paymentConfigFrom({ X402_PAY_TO: PAY_TO, X402_PRICE_MICROCCD: "0" }).ok).toBe(false);
  });
  it("defaults to 0.1 CCD on testnet", () => {
    expect(paymentConfigFrom({ X402_PAY_TO: PAY_TO })).toEqual({ ok: true, config: { network: TESTNET_CAIP2, payTo: PAY_TO, amountMicroCcd: "100000", maxTimeoutSeconds: 300 } });
  });
});

describe("registry.getAgentWallet (recorded fixtures)", () => {
  const client = (body: unknown) =>
    new McpRegistryClient({ baseUrl: "https://registry.test", network: "testnet", timeoutMs: 1000, fetch: (async () => new Response(JSON.stringify(body))) as typeof fetch });
  it("wallet set", async () => {
    expect(await client(walletFixture("agent_a_set")).getAgentWallet(1531)).toEqual({ kind: "ok", wallet: PAY_TO });
  });
  it("null", async () => {
    expect(await client(walletFixture("no_agent_null")).getAgentWallet(999999)).toEqual({ kind: "ok", wallet: null });
  });
});

describe("HttpFacilitator adapter (SYNTHETIC HTTP replies)", () => {
  afterEach(() => vi.unstubAllGlobals());
  const req: PaymentRequirements = { scheme: "exact", network: TESTNET_CAIP2, asset: "CCD", amount: "100000", payTo: PAY_TO, maxTimeoutSeconds: 300, extra: { feePayer: FEE_PAYER } };
  const pl = { x402Version: 2, accepted: req, payload: { synthetic: true } } as PaymentPayload;

  it("sends the bearer token on every call", async () => {
    const seen: string[] = [];
    vi.stubGlobal("fetch", async (_u: unknown, init?: RequestInit) => {
      seen.push(new Headers(init?.headers).get("authorization") ?? "");
      return new Response(JSON.stringify({ isValid: true, payer: WALLET_1449 }));
    });
    await new HttpFacilitator("https://fac.test", 1000, TOKEN32).verify(pl, req);
    expect(seen).toEqual([`Bearer ${TOKEN32}`]);
  });

  it("200 verify -> ok", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ isValid: true, payer: WALLET_1449 })));
    expect(await new HttpFacilitator("https://fac.test", 1000, TOKEN32).verify(pl, req)).toEqual({ kind: "ok", data: { isValid: true, payer: WALLET_1449 } });
  });
  it("400 with an isValid:false body -> ok (a real 'no'), not unavailable", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ isValid: false, invalidReason: "sponsor_mismatch" }), { status: 400 }));
    const r = await new HttpFacilitator("https://fac.test", 1000, TOKEN32).verify(pl, req);
    expect(r).toMatchObject({ kind: "ok", data: { isValid: false, invalidReason: "sponsor_mismatch" } });
  });
  it("network error -> unavailable", async () => {
    vi.stubGlobal("fetch", async () => { throw new TypeError("fetch failed"); });
    expect((await new HttpFacilitator("https://fac.test", 1000, TOKEN32).settle(pl, req)).kind).toBe("unavailable");
  });
  it("tunnel error page -> unavailable", async () => {
    vi.stubGlobal("fetch", async () => new Response("<html>530</html>", { status: 530 }));
    expect((await new HttpFacilitator("https://fac.test", 1000, TOKEN32).supported()).kind).toBe("unavailable");
  });
});
