import { NextResponse } from "next/server";
import { isAuthenticated } from "@/lib/auth";
import { defaultBugHookClient } from "@/lib/bughook";

/**
 * Authenticated Railway endpoint for the iPad POS "Report a Problem" button.
 * Signs with server-only HMAC secret and forwards to `sealevel-hub` via `cloudflared`
 * (or queues offline if `basement` is temporarily unreachable).
 */
export async function POST(request: Request) {
  if (!isAuthenticated(request)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  try {
    const result = await defaultBugHookClient.submitOrQueue(body);
    return NextResponse.json(result, { status: result.delivered ? 201 : 202 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "invalid_request";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
