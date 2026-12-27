import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

import {
  findTeacherPin,
  findTeacherPinByStaff,
  teacherPinExists,
  sharedPinLength,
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
  | { ok: false; reason: "wrong" | "nopin" | "unavailable" | "shared" };

/**
 * Whose PIN this is (T311, Pete: "when a PIN is required, anyone's PIN
 * should be able to be used (this means all PINs must be unique)"). The
 * PIN FINDS its teacher by the keyed lookup and is then checked against
 * that row's scrypt hash; the teacher it names is the one on the record,
 * whoever is signed in. Migration 11 had let two teachers choose the same
 * digits, so a lookup matching two rows is the signed-in teacher when one
 * of them is theirs, else names nobody (`shared`); the admin list says who.
 *
 * The signed-in teacher's own row is still tried when the lookup finds
 * nothing, so a PIN stored under an earlier lookup key (a rotated
 * POS_PIN_PEPPER or POS_SESSION_SECRET) keeps working for its owner.
 * `nopin` is now only "you have none and nobody else's matched"; `wrong`
 * is one answer for every other miss. With no database, the dev env
 * list, by PIN; with neither, `unavailable`.
 */
export async function verifyTeacherPin(
  pin: string,
  signedIn: TeacherIdentity,
): Promise<PinCheck> {
  /* T89 review: envPins() refuses the plaintext list on prod, and that
   * guard reads target(), so the stored target must be loaded first. */
  await ensureTarget();
  const found = await findTeacherPin(pinLookup(pin));
  if (found.available) {
    if (found.row === null && found.shared === true) {
      /* The signed-in teacher's own PIN always means them, shared or not:
       * it worked before T311, and a deploy must not stop it mid-class.
       * Only digits two OTHER teachers share cannot say who is here. */
      const own = await findTeacherPinByStaff(String(signedIn.id));
      if (!own.available) return { ok: false, reason: "unavailable" };
      /* One scrypt, as every other answer costs. */
      const mine = pinMatchesHash(pin, own.row?.pinHash ?? DUMMY_HASH);
      if (own.row !== null && mine) return { ok: true, teacher: signedIn };
      return { ok: false, reason: "shared" };
    }
    if (found.row !== null) {
      const row = found.row;
      if (!pinMatchesHash(pin, row.pinHash)) return { ok: false, reason: "wrong" };
      const id = Number(row.staffId);
      if (!Number.isInteger(id)) return { ok: false, reason: "wrong" };
      return {
        ok: true,
        teacher: {
          id,
          name: id === signedIn.id ? signedIn.name : row.name,
        },
      };
    }
    const own = await findTeacherPinByStaff(String(signedIn.id));
    if (!own.available) return { ok: false, reason: "unavailable" };
    const matched = pinMatchesHash(pin, own.row?.pinHash ?? DUMMY_HASH);
    if (own.row === null) return { ok: false, reason: "nopin" };
    if (!matched) return { ok: false, reason: "wrong" };
    return { ok: true, teacher: signedIn };
  }
  const env = envPins();
  if (env === null) return { ok: false, reason: "unavailable" };
  /* Constant-time over the whole list, no early exit. */
  let hit: string | null = null;
  for (const [candidate, staffId] of env) {
    if (safeEqualStr(candidate, pin)) hit = staffId;
  }
  if (hit === null) return { ok: false, reason: "wrong" };
  const id = Number(hit);
  return {
    ok: true,
    teacher: { id, name: id === signedIn.id ? signedIn.name : `Staff ${hit}` },
  };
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
  return upsertTeacherPin({
    staffId: String(teacher.id),
    name: teacher.name,
    pinHash: hashPin(pin),
    pinLookup: pinLookup(pin),
    setVia,
    pinLength: pin.length,
  });
}

/** How many digits a PIN typed on a pad will have, so the pad can
 *  submit itself on the last digit (Pete: "I should not have to click
 *  Done"). T311: since any teacher's PIN is accepted on any pad, this is
 *  the count EVERY enrolled PIN shares, or null (the Done key) when they
 *  differ. The staff id is kept for callers; it no longer decides. */
export async function teacherPinLength(
  _staffId: number | string,
): Promise<number | null> {
  return sharedPinLength();
}
