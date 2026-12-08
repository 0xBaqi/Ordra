// Web-standard Request -> handle() -> Response. Vercel functions export these.
import { getFacilitator } from "./core.js";
import { handle, MAX_BODY_BYTES } from "./handler.js";

const log = (line: string) => console.log(line); // Vercel keeps function logs; never log keys or tokens

export async function serve(request: Request, path: string): Promise<Response> {
  let f;
  try {
    f = getFacilitator(process.env, log);
  } catch (err) {
    // Misconfigured env: say which setting, never its value.
    return json(500, { error: "facilitator_misconfigured", message: err instanceof Error ? err.message : String(err) });
  }
  const body = request.method === "POST" ? await request.text() : "";
  if (body.length > MAX_BODY_BYTES) return json(413, { error: "body_too_large" });
  const reply = await handle(f.core, f.cfg, {
    method: request.method,
    path,
    authorization: request.headers.get("authorization") ?? undefined,
    body,
    deep: new URL(request.url).searchParams.get("deep") === "1",
  });
  return json(reply.status, reply.body);
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? v.toString() : v)), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}
