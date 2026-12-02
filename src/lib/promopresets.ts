/**
 * T307: the promotion presets (Pete, 2026-12-02: "make a promo button.
 * that opens a modal. they can either select from a preset list or enter
 * a code. i have one to add now: Stone's throw: $20 off, class packs or
 * dropins only. It can use Mindbody code STONESTHROW").
 *
 * A preset is a NAME and a line for the teacher, and a Mindbody promotion
 * code. Tapping one puts the code on the ticket exactly as if it had been
 * typed, so Mindbody alone decides what it is worth and what it applies
 * to (T220): the note here is words for the teacher, never a rule.
 *
 * Where it lives: `app_settings.promo_presets` as a JSON array, edited by
 * an admin in the drawer's Settings tab. With no stored list (no database,
 * or never saved), the studio's starting list below.
 */
import { readSetting, setSetting } from "./db";
import { parsePromotionCode } from "./promocode";

export const PROMO_PRESETS_SETTING_KEY = "promo_presets";
export const MAX_PROMO_PRESETS = 20;
export const MAX_PRESET_NAME = 40;
export const MAX_PRESET_NOTE = 80;

export interface PromoPreset {
  name: string;
  note: string;
  code: string;
}

/** The starting list, Pete's first preset. */
export const DEFAULT_PROMO_PRESETS: PromoPreset[] = [
  {
    name: "Stone's Throw Coffee",
    note: "$20 off, class packs or drop-ins only. Must have receipt.",
    code: "STONESTHROW",
  },
];

/** A whole list, or a refusal in words. */
export function parsePromoPresets(raw: unknown): PromoPreset[] | { error: string } {
  if (!Array.isArray(raw)) return { error: "presets must be a list" };
  if (raw.length > MAX_PROMO_PRESETS) {
    return { error: `At most ${MAX_PROMO_PRESETS} presets.` };
  }
  const out: PromoPreset[] = [];
  for (const r of raw) {
    const name = typeof r?.name === "string" ? r.name.trim() : "";
    const note = typeof r?.note === "string" ? r.note.trim() : "";
    if (name === "" || name.length > MAX_PRESET_NAME) {
      return { error: `Each preset needs a name of 1 to ${MAX_PRESET_NAME} characters.` };
    }
    if (note.length > MAX_PRESET_NOTE) {
      return { error: `A preset's note is at most ${MAX_PRESET_NOTE} characters.` };
    }
    const code = parsePromotionCode(r?.code);
    if ("error" in code) return { error: `${name}: ${code.error}` };
    if (code.code === null) return { error: `${name}: type its Mindbody code.` };
    out.push({ name, note, code: code.code });
  }
  return out;
}

/** The list the screens offer, and where it came from. */
export async function promoPresets(): Promise<{
  presets: PromoPreset[];
  source: "setting" | "default";
  answered: boolean;
}> {
  const { answered, value } = await readSetting(PROMO_PRESETS_SETTING_KEY);
  if (value !== null) {
    try {
      const p = parsePromoPresets(JSON.parse(value));
      if (!("error" in p)) return { presets: p, source: "setting", answered };
      console.warn(`[promo-presets] stored list ignored: ${p.error}`);
    } catch {
      console.warn("[promo-presets] stored list is not JSON; ignored");
    }
  }
  return { presets: DEFAULT_PROMO_PRESETS, source: "default", answered };
}

export async function storePromoPresets(list: PromoPreset[]): Promise<boolean> {
  return setSetting(PROMO_PRESETS_SETTING_KEY, JSON.stringify(list));
}
