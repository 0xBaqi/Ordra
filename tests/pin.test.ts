import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { bytesToHex, checkBuilderResponse, parseParameterHex, type BuilderResponse } from "../web/pin/logic";

const real = JSON.parse(readFileSync(new URL("./fixtures/pin/build_set_agent_uri_token1531.json", import.meta.url), "utf8")) as BuilderResponse;
const SAMPLE_HASH = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"; // sha256("")
const want = { sender: real.sender, hashHex: SAMPLE_HASH };

describe("pin page checks (offline, real recorded registry response)", () => {
  it("decodes the recorded payload: token 1531, URI unchanged, the sample hash", () => {
    const p = parseParameterHex(real.parameter_hex);
    expect(p).toEqual({ tokenId: 1531n, uri: null, hashHex: SAMPLE_HASH });
  });

  it("recorded hex and recorded JSON agree (guards against a mis-transcribed fixture)", () => {
    const j = real.parameter_json as { token_id: string; metadata_hash: { Some: number[][] } };
    expect(bytesToHex(Uint8Array.from(j.metadata_hash.Some[0]!))).toBe(SAMPLE_HASH);
    expect(real.parameter_hex.startsWith("08" + j.token_id)).toBe(true);
  });

  it("accepts the exact transaction the user asked for", () => {
    expect(checkBuilderResponse(real, want).tokenId).toBe(1531n);
  });

  it.each([
    ["wrong network", { ...real, network: "mainnet" }],
    ["wrong contract", { ...real, contract_address: { index: 10082, subindex: 0 } }],
    ["wrong entrypoint", { ...real, receive_name: "CIS-8004.revoke" }],
    ["different sender", { ...real, sender: "4Vrg5rkHN7m2STNTgYAqrxHE1jMAhkeZZ3rfifmtattD9PE5dK" }],
  ])("rejects %s", (_n, r) => {
    expect(() => checkBuilderResponse(r as BuilderResponse, want)).toThrow();
  });

  it("rejects a different hash than the one typed", () => {
    expect(() => checkBuilderResponse(real, { ...want, hashHex: "0".repeat(64) })).toThrow(/hash/);
  });

  it("rejects a payload that would change the URI when the user did not ask to", () => {
    // Synthetic: Some("https://x") for the URI, same hash. Built by hand to exercise the check only.
    const uri = "https://x";
    const hex = "08fb05000000000000" + "01" + "09000000" + Buffer.from(uri).toString("hex") + "01" + SAMPLE_HASH;
    expect(() => checkBuilderResponse({ ...real, parameter_hex: hex }, want)).toThrow(/change the URI/);
    expect(checkBuilderResponse({ ...real, parameter_hex: hex }, { ...want, uri }).uri).toBe(uri);
  });

  it("rejects truncated or padded hex", () => {
    expect(() => parseParameterHex(real.parameter_hex.slice(0, -2))).toThrow();
    expect(() => parseParameterHex(real.parameter_hex + "00")).toThrow(/trailing/);
  });
});
