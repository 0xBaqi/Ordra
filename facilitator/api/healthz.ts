// Vercel function: /api/healthz
import { serve } from "../lib/web.js";

export async function GET(request: Request): Promise<Response> {
  return serve(request, "/healthz");
}
