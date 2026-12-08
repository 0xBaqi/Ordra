// Ordra's x402 facilitator on the laptop: `npm run facilitator` (reads .env, never committed).
// Same code as the Vercel deployment (facilitator/), behind node:http instead of Vercel functions.
// Env: see facilitator/lib/core.ts. PORT default 4021.
import http from "node:http";
import { getFacilitator } from "../../facilitator/lib/core.js";
import { handle, MAX_BODY_BYTES } from "../../facilitator/lib/handler.js";

const { core, cfg, sponsorSource } = getFacilitator(process.env, (line) => console.log(new Date().toISOString(), line));
if (cfg.feePayer === cfg.payTo) console.log("note: sponsor is also payTo (allowed: it receives payments and pays gas)");

const listenPort = Number(process.env.PORT ?? 4021);
http
  .createServer((req, res) => {
    let body = "";
    let tooBig = false;
    req.on("data", (chunk: Buffer) => {
      if (body.length + chunk.length > MAX_BODY_BYTES) tooBig = true;
      else body += chunk.toString("utf8");
    });
    req.on("end", async () => {
      const url = new URL(req.url ?? "/", "http://localhost");
      const reply = tooBig
        ? { status: 413, body: { error: "body_too_large" } }
        : await handle(core, cfg, {
            method: req.method ?? "GET",
            path: url.pathname,
            authorization: req.headers.authorization,
            body,
            deep: url.searchParams.get("deep") === "1",
          });
      res.writeHead(reply.status, { "content-type": "application/json" });
      res.end(JSON.stringify(reply.body, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
    });
  })
  .listen(listenPort, () => {
    console.log(`facilitator on :${listenPort}  sponsor=${cfg.feePayer} (${sponsorSource})  payTo=${cfg.payTo}`);
    console.log("supported:", JSON.stringify(core.getSupported().kinds));
  });
