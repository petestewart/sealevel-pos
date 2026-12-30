import { NextResponse } from "next/server";

import { requireActor } from "@/lib/actor";
import {
  PINS_ENV_VAR,
  PINS_SETTING_KEY,
  teacherPinsRequired,
} from "@/lib/pinsetting";
import { requireSession } from "@/lib/auth";
import { devtoolsEnabled } from "@/lib/calllog";
import { dbAvailable, dbConfigured, setSetting, storageMode } from "@/lib/db";
import { isTargetAdmin } from "@/lib/target";

export const dynamic = "force-dynamic";

/**
 * T313: "approvals ask for a teacher PIN", edited from the drawer's
 * Settings tab, guarded exactly as /api/admin/contract-signature is: the
 * device session, the devtools gate, a signed-in teacher who is a named
 * admin, and a database that answers. Off is the default. Calls Mindbody
 * nowhere and never touches a stored PIN.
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
  const setting = await teacherPinsRequired();
  return {
    teacherPinsRequired: setting.on,
    teacherPinsRequiredSource: setting.source,
    envVar: PINS_ENV_VAR,
    storage: storageMode(),
    configured: dbConfigured(),
    available: await dbAvailable(),
  };
}

async function requireAdmin(
  request: Request,
): Promise<
  { denied: NextResponse; staffId: null } | { denied: null; staffId: number }
> {
  const actor = await requireActor(request);
  if (actor.denied) return { denied: actor.denied, staffId: null };
  if (!isTargetAdmin(actor.session.staffId)) {
    return {
      denied: NextResponse.json({ error: "Not an admin" }, { status: 403 }),
      staffId: null,
    };
  }
  return { denied: null, staffId: actor.session.staffId };
}

export async function GET(request: Request) {
  const denied = gate(request);
  if (denied) return denied;
  const admin = await requireAdmin(request);
  if (admin.denied) return admin.denied;
  return NextResponse.json(await state());
}

export async function PUT(request: Request) {
  const denied = gate(request);
  if (denied) return denied;
  const admin = await requireAdmin(request);
  if (admin.denied) return admin.denied;

  let on: unknown;
  try {
    on = (await request.json())?.on;
  } catch {
    return NextResponse.json({ error: "expected JSON" }, { status: 400 });
  }
  if (on !== true && on !== false) {
    return NextResponse.json({ error: "on must be true or false" }, { status: 400 });
  }

  const before = await teacherPinsRequired();
  if (!dbConfigured() || !(await dbAvailable())) {
    return NextResponse.json(
      {
        error:
          `No database to store this setting in, so ${PINS_ENV_VAR} in ` +
          "the server environment decides. Set DATABASE_URL to change it " +
          "from here.",
        ...(await state()),
        changed: false,
      },
      { status: 503 },
    );
  }
  const wrote = await setSetting(PINS_SETTING_KEY, on ? "true" : "false");
  if (!wrote) {
    return NextResponse.json(
      {
        error: "The database refused the setting, so nothing changed.",
        ...(await state()),
        changed: false,
      },
      { status: 503 },
    );
  }
  /* The one log line, with who: no token, no PIN, nothing else. */
  console.log(
    `[teacher-pins-required] ${before.on ? "on" : "off"} -> ${on ? "on" : "off"} ` +
      `by staff=${admin.staffId}`,
  );
  return NextResponse.json({
    ...(await state()),
    changed: before.on !== on,
    previous: before.on,
  });
}
