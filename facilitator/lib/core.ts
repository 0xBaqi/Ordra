// Build the real facilitator from env, once per process (the gRPC client is reused across
// requests). Used by the Vercel functions and the laptop server alike.
//
//   SPONSOR_KEYS_JSON | SPONSOR_KEYS_FILE | SPONSOR_ADDRESS + SPONSOR_PRIVATE_KEY   pays gas
//   FACILITATOR_TOKEN   shared secret, >= 32 chars; the Worker sends it as a Bearer token
//   ORDRA_PAY_TO        the only payTo this facilitator sponsors
//   MAX_AMOUNT_MICROCCD default 10000000 (10 CCD)
import { x402Facilitator } from "@x402/core/facilitator";
import { ExactConcordiumScheme } from "@x402/concordium/exact/facilitator";
import { getConcordiumGrpcUrl, parseGrpcUrl, toConcordiumFacilitatorSigner } from "@x402/concordium";
import { loadSigner } from "./ccd-signer.js";
import { TESTNET_CAIP2, type Core, type HandlerConfig } from "./handler.js";

export interface Built {
  core: Core;
  cfg: HandlerConfig;
  sponsorSource: string;
}

let built: Built | undefined;

export function getFacilitator(env: NodeJS.ProcessEnv = process.env, log?: (line: string) => void): Built {
  if (built) return built;

  const token = env.FACILITATOR_TOKEN ?? "";
  if (token.length < 32) throw new Error("FACILITATOR_TOKEN must be at least 32 characters (openssl rand -hex 32)");
  const payTo = env.ORDRA_PAY_TO?.trim();
  if (!payTo) throw new Error("ORDRA_PAY_TO is required");

  const sponsor = loadSigner("SPONSOR", env);
  const [host, port] = parseGrpcUrl(getConcordiumGrpcUrl(TESTNET_CAIP2)); // grpc.testnet.concordium.com:20000
  const signer = toConcordiumFacilitatorSigner(sponsor.address, sponsor.signer, { host, port, useTls: true });
  const x402 = new x402Facilitator().register(
    TESTNET_CAIP2,
    new ExactConcordiumScheme({ signer, requireFinalization: true, finalizationTimeoutMs: 60_000 }),
  );

  const core: Core = {
    getSupported: () => x402.getSupported(),
    verify: (p, r) => x402.verify(p, r),
    settle: (p, r) => x402.settle(p, r),
    chainCheck: async () => {
      const info = await signer.getAccountInfo(sponsor.address);
      return { sponsor_balance_microccd: info.accountAmount.microCcdAmount.toString() };
    },
  };

  built = {
    core,
    cfg: { token, payTo, maxAmountMicroCcd: BigInt(env.MAX_AMOUNT_MICROCCD ?? "10000000"), feePayer: sponsor.address, ...(log ? { log } : {}) },
    sponsorSource: sponsor.source,
  };
  return built;
}
