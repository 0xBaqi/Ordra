// Vercel function: /api/verify
import { serve } from "../lib/web.js";

export async function POST(request: Request): Promise<Response> {
  return serve(request, "/verify");
}
