// Vercel function: /api/supported
import { serve } from "../lib/web.js";

export async function GET(request: Request): Promise<Response> {
  return serve(request, "/supported");
}
