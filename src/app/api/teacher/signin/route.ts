import { NextResponse } from "next/server";

import { dailySaleCheckOnce } from "@/lib/salecheck";

import {
  authRequired,
  claimSigninAttempt,
  isAuthenticated,
  issueToken,
  recordSigninSuccess,
  sessionSetCookie,
} from "@/lib/auth";
import {
  adoptServiceToken,
  revokeStaffToken,
  signInAsStaff,
  target,
} from "@/lib/mindbody";
import { ensureTarget } from "@/lib/target";
import { findStaffRow, listStaff } from "@/lib/staff";
import { hasTeacherPin } from "@/lib/teacherpins";
import {
  createStaffSession,
  endStaffSession,
  staffSessionFrom,
  staffSetCookie,
} from "@/lib/staffsession";

export const dynamic = "force-dynamic";

/**
 * POST /api/teacher/signin {username, password} -- start a staff session
 * (T49). The same sign-in T48's enrollment makes, kept this time: the
 * Mindbody token goes into the server-side session Map and the browser
 * gets the opaque `pos_staff` cookie, so every write from this browser
 * runs as this teacher until sign-out or twelve hours.
 *
 * T310: open to any browser, since it replaced the counter PIN as the way
 * in, and a sign-in that stands sets the 30-day device cookie too. The
 * rest is /api/teacher/enroll's discipline: rate-limited on its own counter (five misses, 30s), since
 * every attempt is a sign-in against a teacher's real password; one 401
 * with one wording for an unknown user and a wrong password alike, so
 * the route cannot list who has a login; the password touches no log,
 * no row and no answer; an owner/admin login (User.Id 0, the spec) and
 * a login that is not an active teacher are refused and their token
 * revoked at once. A sign-in over an existing session replaces it (the
 * old token revoked): a shift change is signing in as the next teacher,
 * not signing out first.
 *
 * T80: the answer carries `hasPin`, so the browser can prompt a teacher
 * with no comp PIN to choose one before they reach the roster (Pete:
 * "when a teacher first signs in, if they have not set up a PIN they
 * should be prompted to do so"). Null means PINs are unavailable here
 * (no database), which prompts for nothing. It says whether a PIN
 * exists and nothing about its value.
 *
 * T215: a sign-in goes to the studio the counter is on, and nowhere
 * else. T212 let the gate name the OTHER studio and switch the counter
 * as it signed in; Pete took that off the gate ("The production and
 * sandbox options shouldn't be there, that should just be in
 * settings"), so the switch is the drawer's `PUT /api/admin/target`
 * alone. A `target` naming the other studio (a tab still running the
 * old page) is refused in words before any password is sent, so nobody
 * signs in here believing the counter moved.
 */

export async function POST(request: Request) {
  /* T310: this route is the door, so it asks for no device cookie; a
   * sign-in that stands issues one. */
  const knownBrowser = isAuthenticated(request);
  const lockedFor = claimSigninAttempt(knownBrowser);
  if (lockedFor > 0) {
    return NextResponse.json(
      {
        error: "too many attempts",
        retryAfterSeconds: Math.ceil(lockedFor / 1000),
      },
      { status: 429 },
    );
  }

  let username: unknown;
  let password: unknown;
  let wanted: unknown;
  try {
    ({ username, password, target: wanted } = await request.json());
  } catch {
    return NextResponse.json(
      { error: "username and password are required" },
      { status: 400 },
    );
  }
  if (
    typeof username !== "string" ||
    username.trim().length < 3 ||
    username.length > 200 ||
    typeof password !== "string" ||
    password.length === 0 ||
    password.length > 200
  ) {
    return NextResponse.json(
      { error: "username and password are required" },
      { status: 400 },
    );
  }

  /* T215: the gate no longer switches studios. A stale page asking to
   * is told so, with nothing sent to Mindbody and nothing moved. */
  if (wanted !== undefined) {
    await ensureTarget();
    if (wanted !== target()) {
      return NextResponse.json(
        {
          error:
            "The studio is switched in Settings now, not at sign-in. " +
            "Reload this page, sign in, and switch there. Nothing was switched.",
        },
        { status: 409 },
      );
    }
  }

  let signIn;
  try {
    signIn = await signInAsStaff(username.trim(), password);
  } catch {
    return NextResponse.json(
      { error: "Could not reach Mindbody to check that sign-in." },
      { status: 502 },
    );
  }
  if (!signIn.ok) {
    console.warn(
      `[staff] sign-in refused by Mindbody: usertoken/issue answered HTTP ${signIn.status} for ${username.trim()}`,
    );
    return NextResponse.json(
      { error: "Mindbody did not accept that sign-in.", reason: "teacher" },
      { status: 401 },
    );
  }

  /* The studio's own API login signing in as a teacher (the sandbox's
   * only login; Pete testing on the counter): one token serves both, so
   * the staff read below does not ask for a second issue the sandbox
   * refuses. */
  /* T210: the site the token was issued for, from the sign-in itself.
   * It rides with the session from here on, so the borrow, the restore
   * after a restart and the drawer all know which studio this token
   * belongs to rather than assuming it is whatever the target says
   * later. */
  const siteId = signIn.siteId;
  const isService = adoptServiceToken(username, signIn.token, siteId);
  if (isService) {
    console.log(
      `[staff] sign-in is the service account itself; reusing its token for reads on site ${siteId}`,
    );
  }

  const user = signIn.user;
  if (!Number.isInteger(user.id) || user.id <= 0) {
    console.warn(
      `[staff] sign-in refused: Mindbody issued a token for user id ${String(user.id)} type "${user.type}", which is not a staff member's id`,
    );
    void revokeStaffToken(signIn.token);
    return NextResponse.json(
      {
        error:
          "That sign-in is an owner or admin account, not a teacher's. " +
          "Use the teacher's own Mindbody login.",
      },
      { status: 403 },
    );
  }
  let teachers;
  try {
    teachers = await listStaff();
  } catch (err) {
    void revokeStaffToken(signIn.token);
    return NextResponse.json(
      {
        error: `Could not read the staff list from Mindbody: ${err instanceof Error ? err.message : String(err)}`,
      },
      { status: 502 },
    );
  }
  let staff = teachers.find((t) => t.id === user.id) ?? null;
  if (!staff) {
    /* Not on the filtered list: either inactive, or a real account whose
     * NAME tripped the placeholder test (the sandbox's API user). The
     * password decided who this is; only Active decides whether they
     * may act. */
    let row: Awaited<ReturnType<typeof findStaffRow>> = null;
    try {
      row = await findStaffRow(user.id);
    } catch {
      row = null;
    }
    if (row && !row.active) {
      console.warn(
        `[staff] sign-in refused: user id ${user.id} "${row.name}" is marked inactive by Mindbody`,
      );
    } else if (row) {
      console.log(
        `[staff] sign-in: user id ${user.id} "${row.name}" is active but its name reads as a placeholder; accepted on the password`,
      );
      staff = { id: row.id, name: row.name };
    } else {
      /* Not on any page: Mindbody's staff list omits the account entirely
       * (the sandbox's API user, 2026-09-20). The sign-in answer itself
       * named it, type "Staff", and Mindbody issues no token to a
       * disabled login, so the password is the evidence and the list's
       * silence is not a refusal. */
      const name = `${user.firstName} ${user.lastName}`.trim() || `Staff ${user.id}`;
      console.warn(
        `[staff] sign-in: user id ${user.id} "${name}" type "${user.type}" is not on /staff/staff at all; accepted on the password`,
      );
      staff = { id: user.id, name };
    }
  }
  if (!staff) {
    console.warn(
      `[staff] sign-in refused: user id ${user.id} type "${user.type}" is not in the ${teachers.length} active staff rows /staff/staff returned`,
    );
    void revokeStaffToken(signIn.token);
    return NextResponse.json(
      { error: "That Mindbody login is not an active staff member here." },
      { status: 403 },
    );
  }

  /* A session already here is replaced: its token is revoked so nothing
   * keeps acting as the previous teacher from a cookie that is about to
   * be overwritten. */
  const previous = await staffSessionFrom(request);
  if (previous) await endStaffSession(previous.id);

  const teacher = { id: staff.id, name: staff.name };
  const cookie = await createStaffSession(
    teacher,
    signIn.token,
    Date.now(),
    isService,
    siteId,
  );
  recordSigninSuccess(knownBrowser);
  console.log(`[staff] signed in staff=${teacher.id} site=${siteId}`);
  /* T274: the day's first sign-in reads yesterday's and today's sales
   * back from Mindbody, in the background (reads only, once per studio
   * day per process). The app has no worker; this is its daily clock. */
  dailySaleCheckOnce();
  const response = NextResponse.json({
    ok: true,
    teacher,
    hasPin: await hasTeacherPin(teacher.id),
  });
  response.headers.append("set-cookie", staffSetCookie(cookie));
  if (authRequired()) {
    response.headers.append("set-cookie", sessionSetCookie(issueToken()));
  }
  return response;
}
