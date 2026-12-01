// Pure checks for the hash-pinning page. No DOM, no network: unit-tested offline.
// The page refuses to ask the wallet to sign anything that does not pass these.

export const EXPECTED = {
  network: "testnet",
  index: 12802,
  subindex: 0,
  contractName: "CIS-8004",
  entrypoint: "setAgentURI",
  receiveName: "CIS-8004.setAgentURI",
} as const;

/** Shape of GET /v1/build-set-agent-uri/{badge}, as recorded in tests/fixtures/pin. */
export interface BuilderResponse {
  network: string;
  contract_address: { index: number; subindex: number };
  receive_name: string;
  parameter_json: unknown;
  parameter_hex: string;
  suggested_energy: number;
  sender: string;
}

export interface ParsedParameter {
  tokenId: bigint;
  uri: string | null; // null = leave the URI unchanged
  hashHex: string | null; // null = leave the hash unchanged
}

export const isHash = (s: string) => /^[0-9a-f]{64}$/.test(s);

export function hexToBytes(hex: string): Uint8Array {
  if (!/^([0-9a-f]{2})*$/i.test(hex)) throw new Error("parameter_hex is not valid hex");
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export const bytesToHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

/**
 * Decode the setAgentURI parameter: token_id (u8 length + LE bytes), Option<String> (u32 LE length),
 * Option<[u8;32]>. Must consume every byte.
 */
export function parseParameterHex(hex: string): ParsedParameter {
  const b = hexToBytes(hex);
  let i = 0;
  const need = (n: number) => {
    if (i + n > b.length) throw new Error("parameter_hex is truncated");
  };
  need(1);
  const idLen = b[i++]!;
  if (idLen < 1 || idLen > 8) throw new Error(`unexpected token id length ${idLen}`);
  need(idLen);
  let tokenId = 0n;
  for (let k = idLen - 1; k >= 0; k--) tokenId = (tokenId << 8n) | BigInt(b[i + k]!);
  i += idLen;

  need(1);
  const uriTag = b[i++]!;
  let uri: string | null = null;
  if (uriTag === 1) {
    need(4);
    const len = b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16) | (b[i + 3]! << 24);
    i += 4;
    need(len);
    uri = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(b.slice(i, i + len));
    i += len;
  } else if (uriTag !== 0) throw new Error("bad Option tag for agent_uri");

  need(1);
  const hashTag = b[i++]!;
  let hashHex: string | null = null;
  if (hashTag === 1) {
    need(32);
    hashHex = bytesToHex(b.slice(i, i + 32));
    i += 32;
  } else if (hashTag !== 0) throw new Error("bad Option tag for metadata_hash");

  if (i !== b.length) throw new Error("parameter_hex has trailing bytes");
  return { tokenId, uri, hashHex };
}

export interface Wanted {
  sender: string; // the account the wallet is connected as
  hashHex: string; // sha256 of the card bytes to pin
  uri?: string; // new agent_uri, or undefined to leave it unchanged
}

/** Throws unless the registry's payload is exactly the transaction the user asked for. */
export function checkBuilderResponse(r: BuilderResponse, want: Wanted): ParsedParameter {
  if (r.network !== EXPECTED.network) throw new Error(`registry says network "${r.network}", expected testnet`);
  if (r.contract_address.index !== EXPECTED.index || r.contract_address.subindex !== EXPECTED.subindex)
    throw new Error(`registry targets contract ${r.contract_address.index},${r.contract_address.subindex}, expected 12802,0`);
  if (r.receive_name !== EXPECTED.receiveName) throw new Error(`registry entrypoint is "${r.receive_name}", expected ${EXPECTED.receiveName}`);
  if (r.sender !== want.sender) throw new Error("registry payload was built for a different sender than the connected account");
  if (!isHash(want.hashHex)) throw new Error("hash must be 64 lowercase hex characters");
  const p = parseParameterHex(r.parameter_hex);
  if (p.hashHex !== want.hashHex) throw new Error("payload hash differs from the hash you entered");
  if ((want.uri ?? null) !== p.uri) throw new Error(want.uri ? "payload URI differs from the URI you entered" : "payload would change the URI, but you left it unchanged");
  return p;
}

/** Cheap sanity check for the URI field before it is sent anywhere. */
export function checkUri(uri: string): string {
  if (!/^https:\/\/[^\s]+$/.test(uri)) throw new Error("URI must start with https:// and contain no spaces");
  return uri;
}
