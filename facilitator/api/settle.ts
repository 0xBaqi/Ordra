// Vercel function: /api/settle
import { serve } from "../lib/web.js";

export async function POST(request: Request): Promise<Response> {
  return serve(request, "/settle");
}
