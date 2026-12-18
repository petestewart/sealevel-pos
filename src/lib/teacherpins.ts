import {
  createHmac,
  randomBytes,
  scrypt,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";

import {
  listTeacherPinHashes,
  recordTeacherPinLength,
  teacherPinExists,
  teacherPinLengths,
  upsertTeacherPin,
  type TeacherPinWrite,
} from "./db";
import { isPinShape } from "./comp";
import { target } from "./mindbody";
import { listTeachers } from "./staff";
import { ensureTarget } from "./target";
import type { TeacherIdentity } from "./auth";

/**
 * Teacher PINs (T48). Pete, after T44's last-four-of-a-phone: "we dont
 * have phone #s for everyone", and "if we are going to do PINs we likely
 * need to store them in our own db. even with phone #'s it's not
 * impossible that 2 people could have the same last 4 digits." So a PIN
 * is chosen by the teacher, 4 to 6 digits, stored by us, and unique.
 * (Migration 11 dropped uniqueness; T238 brought it back, because a PIN
 * now names whoever it belongs to, whoever is signed in: see
 * verifyTeacherPin and setTeacherPin.)
 *
 * Storage (db.ts, migration 5): two values per row and never the PIN.
 * `pin_hash` is scrypt with a random per-row salt, the value a match is
 * finally checked against. `pin_lookup` is an HMAC of the PIN under a
 * server-side key, so a check is one indexed read rather than a scrypt
 * per enrolled teacher, and UNIQUE on it is what refuses a second teacher
 * choosing a PIN already in use. The HMAC key is POS_PIN_PEPPER when set,
 * else POS_SESSION_SECRET (production sets at least that, .env.example
 * says so), else an app constant; it is deliberately NOT the device PIN,
 * so rotating POS_PIN does not silently orphan every teacher's PIN.
 * Changing whichever key is in use does, and teachers enroll again; the
 * dedicated pepper exists so the session secret can be rotated (which
 * revokes every session and comp token, its job) without that cost.
 *
 * With no database, a dev-only POS_TEACHER_PINS="<staffId>:<pin>,..." in
 * the environment stands in, refused on the production target: a PIN in
 * plain text in a deploy's environment is not a store, and the app on
 * the studio's counter must have the real one or refuse to comp.
 */

export { isPinShape, PIN_MAX, PIN_MIN } from "./comp";

const LOOKUP_KEY_FALLBACK = "sealevel-pos/teacher-pin-lookup/v1";

function lookupKey(): string {
  const pepper = (process.env.POS_PIN_PEPPER ?? "").trim();
  if (pepper.length > 0) return pepper;
  const secret = (process.env.POS_SESSION_SECRET ?? "").trim();
  return secret.length > 0 ? secret : LOOKUP_KEY_FALLBACK;
}

/** The indexed, keyed lookup value for a PIN. */
export function pinLookup(pin: string): string {
  return createHmac("sha256", lookupKey()).update(pin, "utf8").digest("hex");
}

/** scrypt with a fresh salt: `s1$<salt hex>$<hash hex>`. */
export function hashPin(pin: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(pin, salt, 32);
  return `s1$${salt.toString("hex")}$${hash.toString("hex")}`;
}

/** Whether a PIN matches a stored hash. Constant-time on the hash. */
export function pinMatchesHash(pin: string, stored: string): boolean {
  const parts = stored.split("$");
  if (parts.length !== 3 || parts[0] !== "s1" || !parts[1] || !parts[2]) {
    return false;
  }
  const salt = Buffer.from(parts[1], "hex");
  const expected = Buffer.from(parts[2], "hex");
  const actual = scryptSync(pin, salt, expected.length);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/* --- The env fallback ------------------------------------------------ */

let envWarned = false;

/** POS_TEACHER_PINS parsed, or null when unset, malformed, or on prod.
 *  A PIN listed for two ids names nobody, since uniqueness is the rule
 *  the table enforces and the fallback must not be looser. */
function envPins(): Map<string, string> | null {
  const raw = (process.env.POS_TEACHER_PINS ?? "").trim();
  if (raw.length === 0) return null;
  if (target() === "prod") {
    if (!envWarned) {
      envWarned = true;
      console.warn(
        "[teacher-pins] POS_TEACHER_PINS is set but MINDBODY_TARGET=prod; " +
          "ignored. Teacher PINs on the studio live in the database.",
      );
    }
    return null;
  }
  const byPin = new Map<string, string>();
  const dupes = new Set<string>();
  for (const entry of raw.split(",")) {
    const [idRaw, pinRaw] = entry.split(":").map((s) => s.trim());
    if (!idRaw || !pinRaw || !/^\d+$/.test(idRaw) || !isPinShape(pinRaw)) {
      continue;
    }
    if (byPin.has(pinRaw)) dupes.add(pinRaw);
    byPin.set(pinRaw, idRaw);
  }
  for (const pin of dupes) byPin.delete(pin);
  return byPin;
}

/* --- Verify and set -------------------------------------------------- */

export type PinCheck =
  | { ok: true; teacher: TeacherIdentity }
  | { ok: false; reason: "wrong" | "nopin" | "shared" | "unavailable" };

/**
 * Whose PIN this is (T238, Pete: "Any user's PIN should work and
 * identify who they are ... The current user's PIN works but others
 * don't seem to"). Between migration 11 and T238 this only ever compared
 * the digits with the SIGNED-IN teacher's own row, so a second teacher
 * stepping up to a colleague's iPad was told "That is not your PIN"
 * about a PIN that was theirs. Now ANY enrolled teacher's PIN is
 * accepted, and the teacher it answers with is the PIN's OWNER, who is
 * who every record of the authorization names.
 *
 * `signedIn` is the teacher the session names, and it settles the one
 * question the digits cannot. PINs are unique at setup again (T238),
 * but two rows may still share digits from the months they were not
 * (migration 11), so
 *
 *   - the signed-in teacher's own PIN always means the signed-in
 *     teacher, checked first and at the cost of one scrypt, which is
 *     every PIN entry before T238 and still most of them;
 *   - otherwise the digits are checked against every other row, and
 *     exactly one match is that teacher;
 *   - digits two or more OTHER teachers share cannot say which of them
 *     is at the counter, and a record must never guess a name, so that
 *     is `shared`, refused in words.
 *
 * The database first; with none, the env fallback; with neither,
 * `unavailable`, which the verify route reports as such rather than as a
 * wrong PIN. `nopin` is a signed-in teacher who has not set one yet and
 * typed nobody else's (the route sends them to set it up); `wrong` is
 * one answer for every other miss. The rows are matched by their scrypt
 * hash and never by `pin_lookup`: that column's key moves with
 * POS_SESSION_SECRET, and a lookup written under an older key would
 * make a colleague's good PIN read as wrong, with nothing on screen to
 * say why.
 */
export async function verifyTeacherPin(
  pin: string,
  signedIn: TeacherIdentity,
): Promise<PinCheck> {
  /* T89 review: envPins() below refuses the plaintext POS_TEACHER_PINS
   * list when the target is prod, and nothing else on the comp gate's
   * path loads the stored target: on a fresh process pointed at the
   * studio by the SETTING rather than by MINDBODY_TARGET, that guard
   * read the environment and would have let a dev PIN through against
   * the real studio. */
  await ensureTarget();
  const self = String(signedIn.id);
  const found = await listTeacherPinHashes();
  if (found.available) {
    const own = found.rows.find((r) => r.staffId === self) ?? null;
    /* One scrypt either way. */
    const ownMatched = pinMatchesHash(pin, own?.pinHash ?? DUMMY_HASH);
    if (own !== null && ownMatched) {
      if (own.pinLength === null) {
        await recordTeacherPinLength(own.staffId, pin.length);
      }
      return { ok: true, teacher: signedIn };
    }
    /* Everybody else's, all of them and no early exit: two matches is
     * its own answer, and the time this takes must not say whose row
     * matched. Off the event loop, since it is a scrypt per teacher. */
    const others = found.rows.filter(
      (r) => r.staffId !== self && /^\d{1,12}$/.test(r.staffId),
    );
    const matched = await Promise.all(
      others.map((r) => pinMatchesHashAsync(pin, r.pinHash)),
    );
    const hits = others.filter((_, i) => matched[i] === true);
    if (hits.length > 1) return { ok: false, reason: "shared" };
    const hit = hits[0];
    if (hit === undefined) {
      return { ok: false, reason: own === null ? "nopin" : "wrong" };
    }
    if (hit.pinLength === null) {
      await recordTeacherPinLength(hit.staffId, pin.length);
    }
    return { ok: true, teacher: { id: Number(hit.staffId), name: hit.name } };
  }
  const env = envPins();
  if (env === null) return { ok: false, reason: "unavailable" };
  /* Constant-time over the whole list, no early exit: the time this
   * takes must not say whether the PIN is in it. The list is keyed by
   * PIN and already drops one listed for two ids, so a hit names one
   * teacher. */
  let hit: string | null = null;
  let any = false;
  for (const [candidate, staffId] of env) {
    if (staffId === self) any = true;
    if (safeEqualStr(candidate, pin)) hit = staffId;
  }
  if (hit === null) return { ok: false, reason: any ? "wrong" : "nopin" };
  if (hit === self) return { ok: true, teacher: signedIn };
  /* Somebody else's. The dev list holds ids and no names, so the name
   * is Mindbody's; a staff list that will not answer still leaves the
   * id, which is what the record keys on. */
  let name = `Staff ${hit}`;
  try {
    const teachers = await listTeachers();
    name = teachers.find((t) => String(t.id) === hit)?.name ?? name;
  } catch {
    /* The id stands. */
  }
  return { ok: true, teacher: { id: Number(hit), name } };
}

/** pinMatchesHash without blocking: the check against every OTHER
 *  teacher's row is a scrypt apiece, and a counter with a queue has
 *  other requests in flight. Never rejects; a malformed row is a miss. */
function pinMatchesHashAsync(pin: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 3 || parts[0] !== "s1" || !parts[1] || !parts[2]) {
    return Promise.resolve(false);
  }
  const salt = Buffer.from(parts[1], "hex");
  const expected = Buffer.from(parts[2], "hex");
  return new Promise((resolve) => {
    scrypt(pin, salt, expected.length, (err, actual) => {
      resolve(
        !err &&
          actual.length === expected.length &&
          timingSafeEqual(actual, expected),
      );
    });
  });
}

/** A real hash of a PIN nobody can type (seven digits), so a miss costs
 *  one scrypt like a hit. */
const DUMMY_HASH = hashPin("0000000");

function safeEqualStr(a: string, b: string): boolean {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

/**
 * Whether this teacher already has a PIN (T80, Pete: "when a teacher
 * first signs in, if they have not set up a PIN they should be prompted
 * to do so"). True or false when the store answered; null when there is
 * no database or the read failed, which means PINs are UNAVAILABLE, not
 * unset: nothing could be enrolled, so the sign-in must say so rather
 * than prompt for one. The dev-only POS_TEACHER_PINS list is
 * deliberately not consulted -- a PIN there cannot be set from the
 * screen either, so it is the same "unavailable" as no database.
 * Never throws.
 */
export async function hasTeacherPin(
  staffId: number | string,
): Promise<boolean | null> {
  return teacherPinExists(String(staffId));
}

/** Store (or replace) a teacher's PIN. `setVia` is who vouched for the
 *  identity: "mindbody-signin" or "admin". */
export async function setTeacherPin(
  teacher: TeacherIdentity,
  pin: string,
  setVia: "mindbody-signin" | "admin",
): Promise<TeacherPinWrite> {
  /* PINs are unique again (Pete, on T238: "they have to be unique"): a
   * PIN names whoever typed it, on any iPad, so two teachers must not
   * hold the same digits. Checked against every OTHER teacher's scrypt
   * hash, the same way verifyTeacherPin reads them, because `pin_lookup`
   * moves with its key and an index on it alone would miss a row written
   * under an older one. Migration 19's unique index is the backstop for
   * two teachers choosing the same PIN in the same second. */
  const self = String(teacher.id);
  const held = await listTeacherPinHashes();
  if (!held.available) return { ok: false, reason: "unavailable" };
  const others = held.rows.filter((r) => r.staffId !== self);
  const matched = await Promise.all(
    others.map((r) => pinMatchesHashAsync(pin, r.pinHash)),
  );
  if (matched.some((m) => m)) return { ok: false, reason: "taken" };
  return upsertTeacherPin({
    staffId: String(teacher.id),
    name: teacher.name,
    pinHash: hashPin(pin),
    pinLookup: pinLookup(pin),
    setVia,
    pinLength: pin.length,
  });
}

/**
 * The digit count the PIN pad may submit itself at, for the teacher who
 * is signed in (Pete: "I should not have to click Done"); null keeps the
 * Done key. It is the signed-in teacher's own PIN length, as before,
 * but since T238 only while no enrolled PIN could be LONGER: any
 * teacher's PIN is accepted on this iPad, and a pad that submits at four
 * digits would send the first four of a colleague's six as a miss, which
 * is "my PIN does not work here" by another road. A shorter PIN is typed
 * and finished with Done. A PIN whose length was never recorded (set
 * before migration 10) counts as possibly longer; verifyTeacherPin
 * records it the next time that PIN matches. Null too without a
 * database.
 */
export async function teacherPinLength(
  staffId: number | string,
): Promise<number | null> {
  const lengths = await teacherPinLengths();
  if (lengths === null) return null;
  const own = lengths.get(String(staffId)) ?? null;
  if (own === null) return null;
  for (const n of lengths.values()) {
    if (n === null || n > own) return null;
  }
  return own;
}
