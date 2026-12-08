// Load a Concordium account signer from the environment, for the facilitator (sponsor) and
// scripts/pay.ts (payer). Two formats, because wallets export differently:
//   <PREFIX>_KEYS_FILE    path to a wallet key export (JSON with accountKeys), read with parseWallet
//   <PREFIX>_KEYS_JSON    the same export's contents, for hosts without files (Vercel env var)
//   <PREFIX>_ADDRESS + <PREFIX>_PRIVATE_KEY   a single Ed25519 sign key, 64 hex chars
// Keys are read from the env / a local file only. Never commit either (see .gitignore).
import { readFileSync } from "node:fs";
import { AccountAddress, buildAccountSigner, buildBasicAccountSigner, parseWallet, type AccountSigner } from "@concordium/web-sdk";

export interface LoadedSigner {
  address: string;
  signer: AccountSigner;
  source: string; // for logs; never the key
}

export function loadSigner(prefix: string, env: NodeJS.ProcessEnv = process.env): LoadedSigner {
  const file = env[`${prefix}_KEYS_FILE`];
  const json = env[`${prefix}_KEYS_JSON`];
  if (file || json) {
    const wallet = parseWallet(json ?? readFileSync(file!, "utf8"));
    const source = json ? `${prefix}_KEYS_JSON` : `${prefix}_KEYS_FILE`;
    return { address: wallet.value.address, signer: buildAccountSigner(wallet), source };
  }
  const address = env[`${prefix}_ADDRESS`]?.trim();
  const key = env[`${prefix}_PRIVATE_KEY`]?.trim();
  if (!address || !key) throw new Error(`set ${prefix}_KEYS_FILE, ${prefix}_KEYS_JSON, or both ${prefix}_ADDRESS and ${prefix}_PRIVATE_KEY`);
  if (!/^[0-9a-fA-F]{64}$/.test(key)) throw new Error(`${prefix}_PRIVATE_KEY must be 64 hex characters (an Ed25519 sign key)`);
  AccountAddress.fromBase58(address); // throws on a bad address
  return { address, signer: buildBasicAccountSigner(key), source: `${prefix}_PRIVATE_KEY` };
}
