// Facilitator request handling (facilitator/lib/handler.ts). The x402 core is a SYNTHETIC mock;
// no gRPC, no keys. Addresses are real testnet accounts from recorded fixtures, used as well-formed values.
import { describe, expect, it } from "vitest";
import type { PaymentRequirements } from "@x402/core/types";
import { handle, TESTNET_CAIP2, type Core, type HandlerConfig } from "../facilitator/lib/handler.js";

const PAY_TO = "3fnYqbEn3uBknLFzwpgNn88g5oSU46AVA3Vxfesttaz318eR1B";
const SPONSOR = "4WBJM9RyoYQiwtjB1YxdqJAF1SMVyUao7KjA6fMbQKAUKarpkk";
const TOKEN = "synthetic-facilitator-token-0123456789";
const cfg: HandlerConfig = { token: TOKEN, payTo: PAY_TO, maxAmountMicroCcd: 10_000_000n, feePayer: SPONSOR };
const reqs: PaymentRequirements = { scheme: "exact", network: TESTNET_CAIP2, asset: "CCD", amount: "100000", payTo: PAY_TO, maxTimeoutSeconds: 300, extra: { feePayer: SPONSOR } };

function core() {
  const calls: string[] = [];
  const c: Core = {
    getSupported: () => ({ kinds: [{ x402Version: 2, scheme: "exact", network: TESTNET_CAIP2, extra: { feePayer: SPONSOR } }], extensions: [], signers: {} }),
    verify: async () => (calls.push("verify"), { isValid: true, payer: PAY_TO }),
    settle: async () => (calls.push("settle"), { success: true, transaction: "SYNTHETIC-TX", network: TESTNET_CAIP2 }),
  };
  return { c, calls };
}

const post = (path: string, r: Record<string, unknown> = {}, auth = `Bearer ${TOKEN}`) => ({
  method: "POST", path, authorization: auth,
  body: JSON.stringify({ x402Version: 2, paymentPayload: { x402Version: 2, payload: { synthetic: true } }, paymentRequirements: { ...reqs, ...r } }),
});

describe("facilitator handler", () => {
  it("/healthz is open; everything else needs the token", async () => {
    const { c } = core();
    expect((await handle(c, cfg, { method: "GET", path: "/healthz", authorization: undefined, body: "" })).status).toBe(200);
    expect((await handle(c, cfg, { method: "GET", path: "/supported", authorization: undefined, body: "" })).status).toBe(401);
    expect((await handle(c, cfg, { method: "GET", path: "/supported", authorization: "Bearer wrong", body: "" })).status).toBe(401);
    expect((await handle(c, cfg, { method: "GET", path: "/supported", authorization: `Bearer ${TOKEN}`, body: "" })).status).toBe(200);
  });

  it("verify and settle pass through for Ordra's own requirements", async () => {
    const { c, calls } = core();
    expect((await handle(c, cfg, post("/verify"))).body).toMatchObject({ isValid: true });
    expect((await handle(c, cfg, post("/settle"))).body).toMatchObject({ success: true });
    expect(calls).toEqual(["verify", "settle"]);
  });

  it.each([
    ["someone else's payTo", { payTo: SPONSOR }],
    ["mainnet", { network: "ccd:9dd9ca4d19e9393877d2c44b70f89acb" }],
    ["a PLT instead of CCD", { asset: "USDR" }],
    ["an amount over the cap", { amount: "10000001" }],
    ["another sponsor", { extra: { feePayer: PAY_TO } }],
  ])("refuses to sponsor %s, without touching the chain", async (_name, r) => {
    const { c, calls } = core();
    expect((await handle(c, cfg, post("/settle", r))).body).toMatchObject({ success: false, errorReason: "requirements_not_allowed" });
    expect((await handle(c, cfg, post("/verify", r))).body).toMatchObject({ isValid: false, invalidReason: "requirements_not_allowed" });
    expect(calls).toEqual([]);
  });

  it("a crash in the core is a 502 (Ordra reads it as facilitator_unavailable)", async () => {
    const { c } = core();
    c.settle = async () => { throw new Error("synthetic gRPC outage"); };
    expect((await handle(c, cfg, post("/settle"))).status).toBe(502);
  });

  it("bad JSON is a 400", async () => {
    const { c } = core();
    expect((await handle(c, cfg, { method: "POST", path: "/verify", authorization: `Bearer ${TOKEN}`, body: "{" })).status).toBe(400);
  });

  it("deep health needs the token, then reports the chain", async () => {
    const { c } = core();
    c.chainCheck = async () => ({ sponsor_balance_microccd: "5000000" });
    const h = (auth?: string) => handle(c, cfg, { method: "GET", path: "/healthz", authorization: auth, body: "", deep: true });
    expect((await h()).status).toBe(401);
    expect((await h(`Bearer ${TOKEN}`)).body).toMatchObject({ ok: true, chain: "reachable", sponsor_balance_microccd: "5000000" });
    c.chainCheck = async () => { throw new Error("synthetic: No connection established"); };
    expect(await h(`Bearer ${TOKEN}`)).toMatchObject({ status: 502, body: { chain: "unreachable" } });
  });
});
