/**
 * T309 (Pete): "when the expiration on a pass is extremely far in the
 * future, which is normally for free passes, the expiration date should
 * not show in the UI." Mindbody has no "never expires", so a free or
 * teacher pass carries a date like 2042 or 2843, which reads as a fact
 * worth acting on and is not one.
 *
 * Display only: the data keeps Mindbody's date, and nothing that decides
 * whether a pass is current comes through here.
 */
const FAR_YEARS = 5;

/** The expiry as a screen may show it: null when there is none, or when
 *  it is more than five years away. */
export function shownExpiry(
  expires: string | null | undefined,
  now = new Date(),
): string | null {
  if (!expires) return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  const cutoff = `${now.getFullYear() + FAR_YEARS}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  /* Both are YYYY-MM-DD, so string order is date order. */
  return expires.slice(0, 10) > cutoff ? null : expires;
}
