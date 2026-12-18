/**
 * T238: any enrolled teacher's PIN is accepted whoever is signed in, and
 * the PIN names its OWNER. This drives the real pieces -- the PIN store,
 * /api/teacher/verify's own handler, the token and the waiver gate's
 * reader -- with no Mindbody call anywhere in it.
 *
 * Against a THROWAWAY Postgres (it writes teacher_pins rows for made-up
 * staff ids 101 to 505 and deletes them again; never the studio's
 * database):
 *
 *     docker compose up -d
 *     DATABASE_URL=postgres://pos:pos@localhost:5432/sealevel_pos \
 *       npx tsx scripts/test-any-teacher-pin.ts
 *
 * With no DATABASE_URL it runs the dev POS_TEACHER_PINS fallback and the
 * token checks instead.
 */

process.env.MINDBODY_TARGET = "sandbox";
process.env.MINDBODY_SANDBOX_SITE_ID ??= "-99";
process.env.POS_SESSION_SECRET ??= "t238-test-secret";
delete process.env.POS_PIN;

const DB = (process.env.DATABASE_URL ?? "").trim().length > 0;
if (!DB) {
  process.env.POS_TEACHER_PINS = "101:1111,202:222222,303:3333,404:3333";
}

let failed = 0;
function check(what: string, ok: boolean, detail?: unknown): void {
  if (!ok) failed += 1;
  console.log(
    `${ok ? "ok  " : "FAIL"} ${what}` +
      (ok || detail === undefined ? "" : `  ${JSON.stringify(detail)}`),
  );
}

async function main(): Promise<void> {
  const auth = await import("../src/lib/auth");
  const pins = await import("../src/lib/teacherpins");
  const guard = await import("../src/lib/waiverguard");
  const lines = await import("../src/lib/waiveroverride");
  const sessions = await import("../src/lib/staffsession");
  const verifyRoute = await import("../src/app/api/teacher/verify/route");

  const ana = { id: 101, name: "Ana Signed-In" };
  const bea = { id: 202, name: "Bea Colleague" };
  const cy = { id: 303, name: "Cy Shares" };
  const di = { id: 404, name: "Di Shares" };
  const eli = { id: 505, name: "Eli NoPin" };

  let pool: import("pg").Pool | null = null;
  const ids = ["101", "202", "303", "404", "505"];
  if (DB) {
    const { Pool } = await import("pg");
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
    /* Enrolling migrates the schema on first use. */
    for (const [t, pin] of [
      [ana, "1111"],
      [bea, "222222"],
      [cy, "3333"],
    ] as const) {
      const set = await pins.setTeacherPin(t, pin, "admin");
      check(`enrolled ${t.name}`, set.ok, set);
    }
    /* PINs are unique: a PIN another teacher holds is refused at setup,
     * and a teacher may set their own PIN again. */
    const dupe = await pins.setTeacherPin(di, "3333", "admin");
    check(
      "a PIN another teacher already holds is refused as taken",
      !dupe.ok && dupe.reason === "taken",
      dupe,
    );
    const again = await pins.setTeacherPin(cy, "3333", "admin");
    check("a teacher can set their own PIN again", again.ok, again);
    /* A pair left over from before uniqueness came back: written past
     * setTeacherPin, with the backstop index out of the way as it would
     * be on a database that already held the pair. */
    await pool.query(`DROP INDEX IF EXISTS teacher_pins_pin_lookup_key`);
    await pool.query(
      `INSERT INTO teacher_pins (staff_id, name, pin_hash, pin_lookup, set_via, pin_length)
       VALUES ($1, $2, $3, $4, 'admin', 4)
       ON CONFLICT (staff_id) DO UPDATE
         SET pin_hash = excluded.pin_hash, pin_lookup = excluded.pin_lookup`,
      [String(di.id), di.name, pins.hashPin("3333"), pins.pinLookup("3333")],
    );
  }

  /* ---- The PIN store ---- */
  const own = await pins.verifyTeacherPin("1111", ana);
  check(
    "the signed-in teacher's own PIN names them",
    own.ok && own.teacher.id === 101,
    own,
  );
  const other = await pins.verifyTeacherPin("222222", ana);
  check(
    "a colleague's PIN is accepted while somebody else is signed in, and names the colleague",
    other.ok && other.teacher.id === 202,
    other,
  );
  if (DB) {
    check(
      "the colleague is named as enrolled",
      other.ok && other.teacher.name === bea.name,
      other,
    );
  }
  const miss = await pins.verifyTeacherPin("9999", ana);
  check("a PIN nobody holds is wrong", !miss.ok && miss.reason === "wrong", miss);
  const none = await pins.verifyTeacherPin("9999", eli);
  check(
    "a signed-in teacher with no PIN, typing nobody's, is sent to set one",
    !none.ok && none.reason === "nopin",
    none,
  );
  const borrowed = await pins.verifyTeacherPin("1111", eli);
  check(
    "a teacher with no PIN of their own can still have a colleague authorize",
    borrowed.ok && borrowed.teacher.id === 101,
    borrowed,
  );
  if (DB) {
    const shared = await pins.verifyTeacherPin("3333", ana);
    check(
      "digits two OTHER teachers share are refused, never guessed",
      !shared.ok && shared.reason === "shared",
      shared,
    );
    const sharedOwn = await pins.verifyTeacherPin("3333", cy);
    check(
      "shared digits typed under one holder's own sign-in mean that holder",
      sharedOwn.ok && sharedOwn.teacher.id === 303,
      sharedOwn,
    );
    check(
      "no auto-submit length while a colleague's PIN is longer",
      (await pins.teacherPinLength(101)) === null,
    );
    check(
      "the longest PIN's holder keeps auto-submit",
      (await pins.teacherPinLength(202)) === 6,
    );
    /* A lookup value written under an older key, and a length never
     * recorded: the hash still finds the owner, and the length heals. */
    await pool!.query(
      `UPDATE teacher_pins SET pin_lookup = 'stale', pin_length = NULL
       WHERE staff_id = '202'`,
    );
    check(
      "an unrecorded length counts as possibly longer",
      (await pins.teacherPinLength(202)) === null,
    );
    const stale = await pins.verifyTeacherPin("222222", ana);
    check(
      "a stale pin_lookup does not hide a colleague's PIN",
      stale.ok && stale.teacher.id === 202,
      stale,
    );
    check(
      "a matched PIN records its length",
      (await pins.teacherPinLength(202)) === 6,
    );
  } else {
    const dupe = await pins.verifyTeacherPin("3333", ana);
    check(
      "the dev list drops a PIN listed for two ids",
      !dupe.ok && dupe.reason === "wrong",
      dupe,
    );
  }

  /* ---- The token ---- */
  const token = auth.issueCompToken(bea, "comp", ana.id);
  const named = auth.verifyCompToken(token, "comp", ana.id);
  check(
    "a token names the PIN's owner under the session it was typed in",
    named !== null && named.id === 202 && named.name === bea.name,
    named,
  );
  check(
    "and is refused under any other session (carried across a sign-out)",
    auth.verifyCompToken(token, "comp", bea.id) === null &&
      auth.verifyCompToken(token, "comp", cy.id) === null,
  );
  for (const p of ["overdraft", "override", "approve", "contract", "waiver"] as const) {
    check(
      `a comp token is not a ${p} token`,
      auth.verifyCompToken(token, p, ana.id) === null,
    );
    const t = auth.issueCompToken(bea, p, ana.id);
    check(
      `a colleague's ${p} token is good for ${p}`,
      auth.verifyCompToken(t, p, ana.id)?.id === 202,
    );
  }
  check(
    "a forged owner fails the signature",
    auth.verifyCompToken(token.replace(".202.", ".303."), "comp", ana.id) === null,
  );
  check("spent once", auth.spendCompToken(token) && !auth.spendCompToken(token));
  check(
    "the log tag says both when they differ, one when they do not",
    auth.teacherLogTag(bea, ana.id) === "teacher=202 signed-in=101" &&
      auth.teacherLogTag(ana, ana.id) === "teacher=101",
  );

  /* ---- The real verify route, Ana signed in, Bea's PIN typed ---- */
  const cookie = sessions
    .staffSetCookie(
      await sessions.createStaffSession(ana, "not-a-real-token", Date.now(), false, "-99"),
    )
    .split(";")[0] as string;
  const ask = (body: unknown) =>
    verifyRoute.POST(
      new Request("http://localhost/api/teacher/verify", {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify(body),
      }),
    );
  const res = await ask({ pin: "222222", purpose: "waiver" });
  const body = await res.json();
  check(
    "/api/teacher/verify accepts the colleague's PIN and names the colleague",
    res.status === 200 && body?.teacher?.id === 202,
    { status: res.status, body },
  );
  const session = {
    id: "t238",
    staffId: ana.id,
    name: ana.name,
    token: "not-a-real-token",
    issuedAt: Date.now(),
    isService: false,
    siteId: "-99",
  };
  const claim = guard.claimWaiverOverride(
    { token: body?.token, reason: "scanner down" },
    session,
    "checkin",
  );
  check(
    "the waiver gate takes that token under Ana's session and names Bea",
    claim.ok && claim.override !== null && claim.override.teacher.id === 202,
    claim.ok ? claim.override : "denied",
  );
  if (claim.ok && claim.override !== null) {
    const line = lines.waiverOverrideLine(
      "checkin",
      claim.override.teacher.name,
      claim.override.reason,
    );
    check(
      "the note filed on the client names the PIN's owner",
      line.includes(DB ? bea.name : "202") && !line.includes(ana.name),
      line,
    );
  }
  const again = guard.claimWaiverOverride(
    { token: body?.token, reason: "scanner down" },
    session,
    "checkin",
  );
  check("the same token a second time is refused", !again.ok);
  const wrongUse = await ask({ pin: "222222", purpose: "comp" });
  const wrongBody = await wrongUse.json();
  const crossed = guard.claimWaiverOverride(
    { token: wrongBody?.token, reason: "scanner down" },
    session,
    "checkin",
  );
  check("a comp token is refused at the waiver gate", !crossed.ok);
  const bad = await ask({ pin: "9999" });
  const badBody = await bad.json();
  check(
    "a miss is 401 in words",
    bad.status === 401 && badBody?.error === "That PIN does not match any teacher.",
    badBody,
  );
  if (DB) {
    const two = await ask({ pin: "3333" });
    const twoBody = await two.json();
    check(
      "shared digits are 401 with their own sentence",
      two.status === 401 && /More than one teacher/.test(String(twoBody?.error)),
      twoBody,
    );
  }

  if (pool !== null) {
    await pool.query(`DELETE FROM teacher_pins WHERE staff_id = ANY($1)`, [ids]);
    await pool.query(`DELETE FROM staff_sessions WHERE staff_id = '101'`);
    await pool.end();
  }
  console.log(failed === 0 ? "\nall passed" : `\n${failed} FAILED`);
  process.exit(failed === 0 ? 0 : 1);
}

void main();
