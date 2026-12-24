import { NextResponse } from "next/server";

import {
  actorFields,
  requireActor,
  runAsActor,
  staffSessionEndedResponse,
} from "@/lib/actor";
import { requireSession } from "@/lib/auth";
import { reactivateClient } from "@/lib/clients";

export const dynamic = "force-dynamic";

/**
 * T307: make an archived client active again, from a search row.
 *
 * Same guard order as every write: the device session, then the T50
 * sign-in, then the body; under the teacher's own token with the one
 * loud fallback, recorded by T116, and through mindbody() so dry run and
 * the write guard apply. It changes `Active` and nothing else: nobody is
 * booked, checked in or charged by it.
 *
 * Body: { clientId: string, mindbodyId?: number }
 * Answer: { ok, client, suppressed, ...actorFields }
 */
export async function POST(request: Request) {
  const denied = requireSession(request);
  if (denied) return denied;
  const staff = await requireActor(request);
  if (staff.denied) return staff.denied;
  const { session } = staff;
  let payload: any;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json(
      { error: "A JSON body is required." },
      { status: 400 },
    );
  }
  const clientId =
    typeof payload?.clientId === "string" ? payload.clientId.trim() : "";
  if (!clientId) {
    return NextResponse.json(
      { error: "clientId (string) is required" },
      { status: 400 },
    );
  }
  const uniqueId =
    typeof payload?.mindbodyId === "number" &&
    Number.isFinite(payload.mindbodyId)
      ? payload.mindbodyId
      : null;
  try {
    const run = await runAsActor(session, "/api/client-reactivate", (actor) =>
      reactivateClient(clientId, uniqueId, actor),
    );
    return NextResponse.json({ ok: true, ...run.result, ...actorFields(run) });
  } catch (err) {
    const gone = staffSessionEndedResponse(err);
    if (gone) return gone;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 502 },
    );
  }
}
