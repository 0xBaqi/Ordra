// Bundles web/pin/main.ts into public/pin/pin.js (served by Workers static assets).
// The output is committed so Workers Builds (`npm test`) does not need a bundling step.
import { build } from "esbuild";
import { copyFileSync, mkdirSync } from "node:fs";

mkdirSync("public/pin", { recursive: true });
copyFileSync("web/pin/index.html", "public/pin/index.html");
const r = await build({
  entryPoints: ["web/pin/main.ts"],
  outfile: "public/pin/pin.js",
  bundle: true,
  minify: true,
  platform: "browser",
  format: "iife",
  target: "es2020",
  legalComments: "none",
  define: { global: "globalThis", "process.env.NODE_ENV": '"production"', "process.env": "{}" },
  logLevel: "info",
  metafile: true,
});
console.log("inputs bundled:", Object.keys(r.metafile.inputs).length);
