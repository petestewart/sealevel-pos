import { readSetting } from "./db";

/**
 * T313 (Pete, 2026-12-30: "remove the need for teacher PINs altogether in
 * the application, or make it a setting we can re-enable"): whether an
 * approval asks for a teacher's PIN. DEFAULT OFF.
 *
 * Off, /api/teacher/verify signs the same one-shot, single-purpose token
 * for the teacher who is SIGNED IN, with no PIN. Everything downstream is
 * unchanged: every route still demands a token of its own purpose, spends
 * it once and files the teacher's name. On, the PIN pads come back and
 * verify refuses without one. Stored PINs are never touched either way.
 *
 * A store that goes quiet keeps the last answer it gave, so a blip cannot
 * turn a stored "on" off (T207's rule).
 */
export const PINS_SETTING_KEY = "teacher_pins_required";

/** The fallback for a deployment with no stored answer. */
export const PINS_ENV_VAR = "POS_REQUIRE_TEACHER_PINS";

export interface PinSetting {
  on: boolean;
  source: "setting" | "env";
}

function fromEnv(): boolean {
  const raw = (process.env[PINS_ENV_VAR] ?? "").trim().toLowerCase();
  return raw === "true" || raw === "1";
}

let lastAnswered: boolean | null = null;

export async function teacherPinsRequired(): Promise<PinSetting> {
  const answer = await readSetting(PINS_SETTING_KEY).catch(() => ({
    answered: false as const,
    value: null,
  }));
  if (!answer.answered) {
    return lastAnswered !== null
      ? { on: lastAnswered, source: "setting" }
      : { on: fromEnv(), source: "env" };
  }
  if (answer.value === "true" || answer.value === "false") {
    lastAnswered = answer.value === "true";
    return { on: lastAnswered, source: "setting" };
  }
  lastAnswered = null;
  return { on: fromEnv(), source: "env" };
}
