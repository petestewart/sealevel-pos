import { NextResponse } from "next/server";

import { requireActor } from "@/lib/actor";
import { requireSession } from "@/lib/auth";
import { devtoolsEnabled } from "@/lib/calllog";
import { dbAvailable, dbConfigured } from "@/lib/db";
import {
  parsePromoPresets,
  promoPresets,
  storePromoPresets,
} from "@/lib/promopresets";
import { isTargetAdmin } from "@/lib/target";

export const dynamic = "force-dynamic";

/**
 * T307: the promotion presets the Promo button offers, edited from the
 * drawer's Settings tab by a named admin (the device session, the
 * devtools gate, a signed-in teacher in POS_ADMIN_STAFF_IDS), the
 * auto-promo route's exact gate. GET reads the list; PUT `{presets}`
 * replaces it whole. THIS ROUTE CALLS NO MINDBODY ENDPOINT: what a code
 * is worth is Mindbody's answer on each ticket.
 */

function gate(request: Request): NextResponse | null {
  const denied = requireSession(request);
  if (denied) return denied;
  if (!devtoolsEnabled()) {
    return NextResponse.json({ error: "devtools disabled" }, { status: 404 });
  }
  return null;
}

async function state() {
  const { presets, source } = await promoPresets();
  return {
    presets,
    source,
    configured: dbConfigured(),
    available: await dbAvailable(),
  };
}

export async function GET(request: Request) {
  const denied = gate(request);
  if (denied) return denied;
  return NextResponse.json(await state());
}

export async function PUT(request: Request) {
  const denied = gate(request);
  if (denied) return denied;
  const actor = await requireActor(request);
  if (actor.denied) return actor.denied;
  if (!isTargetAdmin(actor.session.staffId)) {
    return NextResponse.json({ error: "Not an admin" }, { status: 403 });
  }
  let body: any;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "expected JSON" }, { status: 400 });
  }
  const parsed = parsePromoPresets(body?.presets);
  if ("error" in parsed) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }
  if (!dbConfigured() || !(await dbAvailable())) {
    return NextResponse.json(
      { error: "No database answering, so the list cannot be saved." },
      { status: 503 },
    );
  }
  if (!(await storePromoPresets(parsed))) {
    return NextResponse.json({ error: "The store did not take it." }, { status: 503 });
  }
  console.log(
    `[promo-presets] ${parsed.length} saved by staff=${actor.session.staffId}: ` +
      parsed.map((p) => p.code).join(","),
  );
  return NextResponse.json(await state());
}
