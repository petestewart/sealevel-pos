import { fetchPasses } from "./clientcontext";
import {
  isStaffPresetKind,
  STAFF_DISCOUNT_PERCENT,
  type Discount,
  type StaffPresetKind,
} from "./comp";
import { target } from "./mindbody";
import { studioWall } from "./roster";

/**
 * T306: who takes the studio's staff discount with no PIN (Pete: "We need
 * to track who is teachers and who is on trades (cleaners, etc).
 * Whenever the client is one of them, the discount should not require a
 * PIN").
 *
 * Mindbody already says it (Pete: "teachers have a 'Teacher Sealevel'
 * membership in their profile. others have a 'Cleaning Trade'
 * membership. that should be sufficient"). Those are $0 PRICING OPTIONS
 * the client holds, not Mindbody memberships: read live on site 471
 * (2026-12-02), `/client/activeclientmemberships` is empty for every
 * teacher, and `/client/clientservices` carries "Teacher Sealevel"
 * (products 319 and 412), "Teacher - Sealevel Teachers Only" (81, older
 * instances still named "Teacher Bikram Yoga Seattle" or "Teacher BYS")
 * and "Cleaning Trade" (308). So the rule is on the NAME of a current,
 * unexpired pass the client holds, which covers every product id those
 * names have had: a name starting with the word "Teacher" is a teacher
 * ("Resident Teacher Plus One", 341, is a guest's pass and does not
 * start with it), and a name with the word "Trade" in it is trade.
 *
 * Nothing is stored: one read of the client's passes, cached two minutes
 * per target and client, the same read the roster's picker makes.
 *
 * What the pass waives is NARROW, and decided on the server: the PIN for
 * the client's OWN preset (Teacher for a teacher, Cleaner for trade), at
 * exactly the studio's percent, on a ticket whose payer is that client.
 * Any other discount, any other percent, or a read that failed still
 * asks for a PIN. The teacher on the record is the one signed in.
 */

export type StaffDiscountKind = "teacher" | "trade";

export interface StaffDiscountMark {
  kind: StaffDiscountKind;
  /** The pass that says so, as Mindbody names it. */
  passName: string;
}

/** The preset a kind takes. */
export const PRESET_FOR_MARK: Record<StaffDiscountKind, StaffPresetKind> = {
  teacher: "teacher",
  trade: "cleaner",
};

/** The kind a pass name says, or null. */
export function markFromPassName(name: string): StaffDiscountKind | null {
  const n = name.trim();
  if (/^teacher\b/i.test(n)) return "teacher";
  if (/\btrade\b/i.test(n)) return "trade";
  return null;
}

const TTL_MS = 2 * 60 * 1000;
const cache = new Map<string, { at: number; mark: StaffDiscountMark | null }>();

/** One client's mark, null when they hold no such pass, or `undefined`
 *  when Mindbody could not be read, which callers read as "not known":
 *  the PIN is asked as usual. */
export async function staffDiscountFor(
  clientId: string,
  now = new Date(),
): Promise<StaffDiscountMark | null | undefined> {
  const id = clientId.trim();
  if (id === "") return null;
  const key = `${target()}|${id}`;
  const hit = cache.get(key);
  if (hit && now.getTime() - hit.at < TTL_MS) return hit.mark;
  let passes;
  try {
    passes = await fetchPasses(id, now);
  } catch (err) {
    console.warn(
      `[staff-discount] passes for client ${id} could not be read: ` +
        (err instanceof Error ? err.message : String(err)),
    );
    return undefined;
  }
  const today = studioWall(now).slice(0, 10);
  let mark: StaffDiscountMark | null = null;
  for (const p of passes) {
    if (p.expires !== null && p.expires.slice(0, 10) < today) continue;
    const kind = markFromPassName(p.name);
    if (kind === null) continue;
    /* A teacher who is also on trade takes the teacher's. */
    if (mark === null || kind === "teacher") mark = { kind, passName: p.name };
  }
  if (cache.size > 500) cache.clear();
  cache.set(key, { at: now.getTime(), mark });
  return mark;
}

/**
 * Whether this discount, for this payer, needs no PIN: the payer holds a
 * teacher or trade pass, the reason is their own preset, and it is
 * exactly the studio's percent. Returns the mark when it does, null
 * otherwise (including a read that failed).
 */
export async function staffDiscountWaivesPin(input: {
  clientId: unknown;
  discount: Discount;
  reasonKind: unknown;
}): Promise<StaffDiscountMark | null> {
  if (typeof input.clientId !== "string" || input.clientId.trim() === "") {
    return null;
  }
  if (!isStaffPresetKind(input.reasonKind)) return null;
  if (
    input.discount.mode !== "percent" ||
    input.discount.value !== STAFF_DISCOUNT_PERCENT
  ) {
    return null;
  }
  const mark = await staffDiscountFor(input.clientId);
  if (!mark) return null;
  return PRESET_FOR_MARK[mark.kind] === input.reasonKind ? mark : null;
}

/** The preset rule on its own, PIN or no PIN: a Teacher or Cleaner
 *  reason is the studio's percent and nothing else. Null when fine. */
export function presetRefusal(
  reasonKind: unknown,
  discount: Discount,
): string | null {
  if (!isStaffPresetKind(reasonKind)) return null;
  if (
    discount.mode === "percent" &&
    discount.value === STAFF_DISCOUNT_PERCENT
  ) {
    return null;
  }
  return `The ${reasonKind === "teacher" ? "Teacher" : "Cleaner"} discount is ${STAFF_DISCOUNT_PERCENT}%.`;
}
