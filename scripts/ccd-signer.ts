// Load a Concordium account signer from the environment, for the facilitator (sponsor) and
// scripts/pay.ts (payer). Two formats, because wallets export differently:
//   <PREFIX>_KEYS_FILE    path to a wallet key export (JSON with accountKeys), read with parseWallet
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
  if (file) {
    const wallet = parseWallet(readFileSync(file, "utf8"));
    return { address: wallet.value.address, signer: buildAccountSigner(wallet), source: `${prefix}_KEYS_FILE` };
  }
  const address = env[`${prefix}_ADDRESS`]?.trim();
  const key = env[`${prefix}_PRIVATE_KEY`]?.trim();
  if (!address || !key) throw new Error(`set ${prefix}_KEYS_FILE, or both ${prefix}_ADDRESS and ${prefix}_PRIVATE_KEY`);
  if (!/^[0-9a-fA-F]{64}$/.test(key)) throw new Error(`${prefix}_PRIVATE_KEY must be 64 hex characters (an Ed25519 sign key)`);
  AccountAddress.fromBase58(address); // throws on a bad address
  return { address, signer: buildBasicAccountSigner(key), source: `${prefix}_PRIVATE_KEY` };
}
