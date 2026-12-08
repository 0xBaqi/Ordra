// Ordra's x402 facilitator (Node; needs gRPC). Run on the laptop: `npm run facilitator`.
// Reads .env (never committed). See docs/X402-RUNBOOK.md.
//
//   SPONSOR_KEYS_FILE or SPONSOR_ADDRESS + SPONSOR_PRIVATE_KEY   the account that pays gas
//   FACILITATOR_TOKEN   shared secret, >= 32 chars; the Worker sends it as a Bearer token
//   ORDRA_PAY_TO        the only payTo this facilitator will sponsor
//   MAX_AMOUNT_MICROCCD default 10000000 (10 CCD)
//   PORT                default 4021
import http from "node:http";
import { x402Facilitator } from "@x402/core/facilitator";
import { ExactConcordiumScheme } from "@x402/concordium/exact/facilitator";
import { getConcordiumGrpcUrl, parseGrpcUrl, toConcordiumFacilitatorSigner } from "@x402/concordium";
import { loadSigner } from "../ccd-signer";
import { handle, MAX_BODY_BYTES, TESTNET_CAIP2, type HandlerConfig } from "./handler";

const env = process.env;
const token = env.FACILITATOR_TOKEN ?? "";
if (token.length < 32) throw new Error("FACILITATOR_TOKEN must be at least 32 characters (openssl rand -hex 32)");
const payTo = env.ORDRA_PAY_TO?.trim();
if (!payTo) throw new Error("ORDRA_PAY_TO is required");

const sponsor = loadSigner("SPONSOR");
if (sponsor.address === payTo) console.log("note: sponsor is also payTo (allowed: the sponsor receives payments and pays gas)");

const [host, port] = parseGrpcUrl(getConcordiumGrpcUrl(TESTNET_CAIP2)); // grpc.testnet.concordium.com:20000
const signer = toConcordiumFacilitatorSigner(sponsor.address, sponsor.signer, { host, port, useTls: true });
const core = new x402Facilitator().register(
  TESTNET_CAIP2,
  new ExactConcordiumScheme({ signer, requireFinalization: true, finalizationTimeoutMs: 60_000 }),
);

const cfg: HandlerConfig = {
  token,
  payTo,
  maxAmountMicroCcd: BigInt(env.MAX_AMOUNT_MICROCCD ?? "10000000"),
  feePayer: sponsor.address,
  log: (line) => console.log(new Date().toISOString(), line),
};

const listenPort = Number(env.PORT ?? 4021);
http
  .createServer((req, res) => {
    let body = "";
    let tooBig = false;
    req.on("data", (chunk: Buffer) => {
      if (body.length + chunk.length > MAX_BODY_BYTES) tooBig = true;
      else body += chunk.toString("utf8");
    });
    req.on("end", async () => {
      const reply = tooBig
        ? { status: 413, body: { error: "body_too_large" } }
        : await handle(core, cfg, {
            method: req.method ?? "GET",
            path: (req.url ?? "/").split("?")[0]!,
            authorization: req.headers.authorization,
            body,
          });
      res.writeHead(reply.status, { "content-type": "application/json" });
      res.end(JSON.stringify(reply.body, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
    });
  })
  .listen(listenPort, () => {
    console.log(`facilitator on :${listenPort}  network=${TESTNET_CAIP2}  sponsor=${sponsor.address} (${sponsor.source})  payTo=${payTo}`);
    console.log("supported:", JSON.stringify(core.getSupported().kinds));
  });
