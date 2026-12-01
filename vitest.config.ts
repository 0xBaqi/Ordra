import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// "cloudflare:workers" only exists inside workerd; tests run in node and use a stub.
export default defineConfig({
  resolve: { alias: { "cloudflare:workers": fileURLToPath(new URL("./tests/stubs/cloudflare-workers.ts", import.meta.url)) } },
  test: { include: ["tests/**/*.test.ts"], environment: "node" },
});
