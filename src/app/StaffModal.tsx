"use client";

import { useCallback, useEffect, useState } from "react";

import ReaderPair from "./ReaderPair";
import SalesSheet from "./SalesSheet";
import PasswordInput from "./PasswordInput";
import PinModal from "./PinModal";
import { usePinsRequired } from "./pins";
import { ReloadApp } from "./UpdateBanner";

/**
 * The staff sign-in (T49), required since T50. Pete: "seems like it's
 * optional to login. that shouldn't be the case." Every write runs
 * under the signed-in teacher's own Mindbody token, so Mindbody's
 * records name them, and the server refuses a write with nobody signed
 * in (`reason: "staff"`), so the app does not show the roster until
 * someone is.
 *
 * Two faces. Signed out: email and password (autoComplete username /
 * current-password, so a saved login fills), Sign in. Signed in: the
 * name, the probe summary (what their Mindbody login can actually do,
 * from /api/teacher/probe) and Sign out. The password is sent once and
 * cleared from state on every answer; it is never kept.
 *
 * `required` is the gate (T50): the same form rendered full-screen in
 * place of the roster, with no way past it but signing in. No Cancel,
 * no scrim tap, no Escape, and the scrim is opaque so nothing shows
 * through. The signed-in face never renders under `required`; the gate
 * unmounts the moment a sign-in lands. Otherwise the modal opens from
 * the nav bar's Profile item (T85; the header icon until then), in its
 * signed-in state, and closes by its X, the scrim or Escape (T50
 * review: no big Close button).
 *
 * T80: the signed-in face also carries the comp PIN. It asks
 * /api/teacher whether this teacher has one and offers "Set up PIN" or
 * "Change PIN", both opening the one PinModal box, which needs no
 * password because this session is the proof. With no database there is
 * nowhere to keep a PIN, and it says that instead of offering a button
 * that could only fail.
 */

/** The X that closes the signed-in account modal (T50 review, Pete's
 *  rule for every modal this pass: X and scrim tap, no big Close). The
 *  same glyph as the search and profile modals' X. */
function CloseIcon() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      <path
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
        d="M6 6l12 12M18 6L6 18"
      />
    </svg>
  );
}

export interface Teacher {
  id: number;
  name: string;
}

export interface ProbeResult {
  teacher: Teacher;
  tokenOk: boolean;
  group: string | null;
  ipRestricted: boolean;
  allowed: { name: string; allowed: boolean }[];
  denied: string[];
  sale:
    | { ok: true; total: number | null; item: string }
    | { ok: false; error: string; item: string | null }
    | { skipped: string }
    | { suppressed: true; item: string };
}

/** What each needed permission lets the counter do, for the summary. */
const CAPABILITY: Record<string, string> = {
  LaunchSignInScreen: "check in",
  BookClassesAndEventsWithoutPayment: "book",
  MakeSales: "sell",
  CreateRetailTickets: "sell",
  AddProductsOnRetailScreen: "sell",
  UseStoredCreditCards: "charge a stored card",
};

export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || name;
}

/** "Kim's Mindbody account can check in, book, and sell" or "cannot:
 *  <list>". The Test price counts as selling: a permission list that
 *  says yes while the cart says no is exactly the case the probe exists
 *  to catch. */
export function probeSummary(probe: ProbeResult): string {
  const who = `${firstName(probe.teacher.name)}'s Mindbody account`;
  const cannot: string[] = [];
  for (const p of probe.allowed) {
    if (!p.allowed) {
      const cap = CAPABILITY[p.name] ?? p.name;
      const line = `${cap} (${p.name})`;
      if (!cannot.includes(line)) cannot.push(line);
    }
  }
  if ("ok" in probe.sale && probe.sale.ok === false) {
    cannot.push(`price a sale (${probe.sale.error})`);
  }
  if (cannot.length === 0) {
    return `${who} can check in, book, and sell.`;
  }
  return `${who} cannot: ${cannot.join("; ")}.`;
}

export default function StaffModal({
  open,
  teacher,
  onClose,
  onTeacherChange,
  required = false,
  notice = null,
}: {
  open: boolean;
  teacher: Teacher | null;
  onClose: () => void;
  /** The session changed: signed in as someone, or signed out (null).
   *  T80: a sign-in also reports whether that teacher has a comp PIN
   *  (null: PINs are unavailable), which is what the caller prompts on. */
  onTeacherChange: (teacher: Teacher | null, hasPin?: boolean | null) => void;
  /** T50: the full-screen gate. Not dismissable. */
  required?: boolean;
  /** T50 review: why the gate is back, when a write was refused for a
   *  sign-in that ended (the server's own line, so it says what was and
   *  was not sent). Shown where a wrong password would be. */
  notice?: string | null;
}) {
  /** T313: whether approvals ask for a PIN at all. */
  const withPin = usePinsRequired();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [probe, setProbe] = useState<ProbeResult | null>(null);
  const [probeBusy, setProbeBusy] = useState(false);
  const [probeError, setProbeError] = useState<string | null>(null);
  /** T80: whether this teacher has a comp PIN. `undefined` until
   *  /api/teacher answers (the row renders on nothing), null when PINs
   *  are unavailable here. */
  const [hasPin, setHasPin] = useState<boolean | null | undefined>(undefined);
  const [pinOpen, setPinOpen] = useState(false);
  /** T274: how many of the last week's sales the read-back found wrong,
   *  for an ADMIN; undefined for everyone else (the server answers 403),
   *  which draws no Sales control at all. */
  const [salesProblems, setSalesProblems] = useState<number | null | undefined>(
    undefined,
  );
  const [salesOpen, setSalesOpen] = useState(false);
  /** T227: whether the card reader is switched on here (the switch, not
   *  the pairing), which is what offers "Connect card reader". */
  const [readerOn, setReaderOn] = useState<{ paired: boolean } | null>(null);
  const [pairOpen, setPairOpen] = useState(false);

  const runProbe = useCallback(async () => {
    setProbeBusy(true);
    setProbeError(null);
    try {
      const res = await fetch("/api/teacher/probe");
      const body = await res.json().catch(() => null);
      if (res.status === 401 && body?.staffSessionEnded) {
        onTeacherChange(null);
        setProbe(null);
        setProbeError(String(body.error ?? "Sign in again."));
        return;
      }
      if (!res.ok) {
        setProbeError(String(body?.error ?? `HTTP ${res.status}`));
        return;
      }
      setProbe(body as ProbeResult);
    } catch (err) {
      setProbeError(err instanceof Error ? err.message : String(err));
    } finally {
      setProbeBusy(false);
    }
  }, [onTeacherChange]);

  /* Each opening starts clean, or with the notice the gate was given. */
  useEffect(() => {
    if (open) setMsg(notice ?? null);
  }, [open, notice]);

  /* T274: whether this teacher may open the Sales sheet, and what it
   * would show first. A 403 (not an admin) or a failed read offers
   * nothing. */
  useEffect(() => {
    if (!open || !teacher) {
      setSalesProblems(undefined);
      return;
    }
    let cancelled = false;
    fetch("/api/sale-log?problems=1")
      .then(async (r) => (r.ok ? r.json() : null))
      .then((body) => {
        if (cancelled) return;
        if (body === null) setSalesProblems(undefined);
        else setSalesProblems(typeof body.problems === "number" ? body.problems : null);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open, teacher]);

  /* T227: the card reader's switch and pairing, read on each opening. */
  useEffect(() => {
    if (!open || !teacher) {
      setReaderOn(null);
      return;
    }
    let cancelled = false;
    fetch("/api/reader/status")
      .then(async (r) => (r.ok ? r.json() : null))
      .then((body) => {
        if (cancelled) return;
        setReaderOn(body?.enabled === true ? { paired: body.paired === true } : null);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open, teacher, pairOpen]);

  /* T80: and whether they have a PIN, read the same way. A failed read
   * leaves it unknown, which offers nothing rather than offering a
   * "Set up PIN" that cannot be honoured. */
  useEffect(() => {
    if (!open || !teacher) {
      setHasPin(undefined);
      return;
    }
    let cancelled = false;
    fetch("/api/teacher")
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => {
        if (cancelled) return;
        const v = body?.hasPin;
        setHasPin(v === true || v === false || v === null ? v : undefined);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open, teacher]);

  /* The probe runs whenever the modal is open on a signed-in teacher:
   * on opening, and again the moment a sign-in lands (the teacher prop
   * changes), so the sign-in handler does not run it a second time. */
  useEffect(() => {
    if (!open) return;
    if (teacher) void runProbe();
    else {
      setProbe(null);
      setProbeError(null);
    }
  }, [open, teacher, runProbe]);

  /* Escape closes the modal; the gate has nothing to close to. While
   * the PIN box stands in for this modal (T80) it owns Escape: this
   * component is still mounted behind it, and with both listening one
   * Escape shut the PIN box AND the account modal it should have come
   * back to, which Cancel and a scrim tap do not. */
  useEffect(() => {
    if (!open || required || pinOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, required, pinOpen, onClose]);

  const valid = username.trim().length >= 3 && password.length > 0;
  /* T311 (Pete: "when someone signs in, the email address should
   * auto-complete"): the usernames that have signed in on THIS iPad, kept
   * in its localStorage (never a password), offered as the field's
   * suggestions. Read when the gate shows, so a teacher who signed in
   * earlier finds their address after the first letters. */
  const [knownUsernames, setKnownUsernames] = useState<string[]>([]);
  useEffect(() => {
    if (open) setKnownUsernames(readKnownUsernames());
  }, [open]);

  const signIn = async () => {
    if (busy || !valid) return;
    setBusy(true);
    setMsg(null);
    /* T215: the gate no longer picks a studio. A sign-in goes to the
     * studio the counter is on, and the switch lives in the drawer's
     * Settings tab, for an admin who is signed in. */
    const sent = { username: username.trim(), password };
    /* The password leaves state the moment it is sent. */
    setPassword("");
    try {
      const res = await fetch("/api/teacher/signin", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(sent),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setMsg(
          res.status === 429
            ? `Too many attempts. Try again in ${body?.retryAfterSeconds ?? 30}s.`
            : String(body?.error ?? `HTTP ${res.status}`),
        );
        return;
      }
      const t = body?.teacher as Teacher;
      rememberUsername(sent.username);
      const pinKnown = body?.hasPin;
      setUsername("");
      onTeacherChange(
        t,
        pinKnown === true || pinKnown === false ? pinKnown : null,
      );
      setMsg(`Signed in as ${t.name}.`);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await fetch("/api/teacher/signout", { method: "POST" });
    } catch {
      /* The cookie may still stand; the next write says so. */
    } finally {
      setBusy(false);
      setProbe(null);
      onTeacherChange(null);
      onClose();
    }
  };

  if (!open) return null;

  /* T80: the PIN box REPLACES this modal while it is up rather than
   * stacking on it. Two boxes at once, one half behind the other, reads
   * as a mistake; closing it comes straight back here. */
  if (teacher && pinOpen) {
    return (
      <PinModal
        open
        teacher={teacher}
        mode={hasPin === true ? "change" : "set"}
        dismissLabel="Cancel"
        onClose={() => setPinOpen(false)}
        onDone={() => {
          setPinOpen(false);
          setHasPin(true);
          setMsg("PIN set");
        }}
      />
    );
  }

  return (
    <div
      className={required ? "modal-scrim staff-gate" : "modal-scrim"}
      role="presentation"
      onClick={(e) => {
        if (!required && e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="modal modal-staff"
        role="dialog"
        aria-label={teacher ? "Signed-in teacher" : "Staff sign-in"}
      >
        {teacher ? (
          <>
            <button
              className="row-icon modal-x"
              aria-label="Close"
              onClick={onClose}
            >
              <CloseIcon />
            </button>
            <div className="modal-head">
              <p className="modal-kicker">Signed in</p>
              <p className="modal-title">{teacher.name}</p>
            </div>
            <p className="reason-sub">
              Signed in to Mindbody. Check-ins, bookings and sales from this
              iPad are recorded under this login until sign-out or two
              hours.
            </p>
            {msg ? <p className="reason-note">{msg}</p> : null}
            {withPin && hasPin === null ? (
              <p className="reason-note">
                PINs are unavailable on this counter, so there is none to
                set. A comp needs the database.
              </p>
            ) : null}
            <ProbeView
              probe={probe}
              busy={probeBusy}
              error={probeError}
              onRun={() => void runProbe()}
            />
            {readerOn !== null ? (
              <button className="sales-open" onClick={() => setPairOpen(true)}>
                {readerOn.paired ? "Card reader connected. Connect again" : "Connect card reader"}
              </button>
            ) : null}
            {salesProblems !== undefined ? (
              <button
                className={salesProblems ? "sales-open bad" : "sales-open"}
                onClick={() => setSalesOpen(true)}
              >
                {salesProblems
                  ? `Sales log: ${salesProblems} to look at`
                  : "Sales log"}
              </button>
            ) : null}
            <div className="modal-actions">
              {withPin && (hasPin === true || hasPin === false) ? (
                <button
                  className="modal-cancel"
                  disabled={busy}
                  onClick={() => {
                    setMsg(null);
                    setPinOpen(true);
                  }}
                >
                  {hasPin ? "Change PIN" : "Set up PIN"}
                </button>
              ) : null}
              {/* T246: picks up a new deploy. Always reloads; the
                  "A new version is ready" banner is the careful one. */}
              <ReloadApp buttonClass="modal-cancel" />
              <button
                className="modal-confirm"
                disabled={busy}
                onClick={() => void signOut()}
              >
                Sign out
              </button>
            </div>
            <ReaderPair open={pairOpen} onClose={() => setPairOpen(false)} />
            <SalesSheet
              open={salesOpen}
              today={studioToday()}
              onClose={() => setSalesOpen(false)}
            />
          </>
        ) : (
          <>
            <div className="modal-head">
              <p className="modal-kicker">Staff</p>
              <p className="modal-title">Sign in to Mindbody</p>
            </div>
            {/* T215: above the fields, not under them. With the keyboard
                up the box's last row sticks to its bottom, so a refusal
                written under the password field sat behind Sign in. */}
            {msg ? <p className="lock-msg">{msg}</p> : null}
            <input
              className="reason-input"
              type="email"
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              list="staff-signin-usernames"
              autoFocus
              placeholder="Mindbody username (email)"
              aria-label="Mindbody username"
              value={username}
              disabled={busy}
              onChange={(e) => setUsername(e.target.value)}
            />
            <datalist id="staff-signin-usernames">
              {knownUsernames.map((u) => (
                <option key={u} value={u} />
              ))}
            </datalist>
            <PasswordInput
              placeholder="Mindbody password"
              label="Mindbody password"
              value={password}
              disabled={busy}
              onChange={setPassword}
              onKeyDown={(e) => {
                if (e.key === "Enter") void signIn();
              }}
            />
            <div className="modal-actions">
              {required ? null : (
                <button
                  className="modal-cancel"
                  disabled={busy}
                  onClick={onClose}
                >
                  Cancel
                </button>
              )}
              <button
                className="modal-confirm go"
                disabled={busy || !valid}
                onClick={() => void signIn()}
              >
                {busy ? "Signing in" : "Sign in"}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** The probe's answer, in one line and then the six permissions. Also
 *  rendered in the dev drawer's Settings tab. */
export function ProbeView({
  probe,
  busy,
  error,
  onRun,
}: {
  probe: ProbeResult | null;
  busy: boolean;
  error: string | null;
  onRun: () => void;
}) {
  return (
    <div className="probe">
      {busy && !probe ? (
        <p className="reason-note">Checking what this login can do...</p>
      ) : null}
      {error ? <p className="lock-msg">{error}</p> : null}
      {probe ? (
        <>
          <p className="probe-summary">{probeSummary(probe)}</p>
          <p className="reason-note">
            Permission group {probe.group ?? "(unnamed)"}
            {probe.ipRestricted ? ", IP restricted" : ""}.
          </p>
          <ul className="probe-list" aria-label="Permissions this app needs">
            {probe.allowed.map((p) => (
              <li key={p.name} className={p.allowed ? "probe-ok" : "probe-no"}>
                <span aria-hidden="true">{p.allowed ? "✓" : "✗"}</span>{" "}
                {p.name}
              </li>
            ))}
            <li
              className={
                "ok" in probe.sale
                  ? probe.sale.ok
                    ? "probe-ok"
                    : "probe-no"
                  : "probe-skip"
              }
            >
              <span aria-hidden="true">
                {"ok" in probe.sale ? (probe.sale.ok ? "✓" : "✗") : "–"}
              </span>{" "}
              {"skipped" in probe.sale
                ? `Test price skipped: ${probe.sale.skipped}`
                : "suppressed" in probe.sale
                  ? `Test price of ${probe.sale.item} suppressed (dry run)`
                  : probe.sale.ok
                    ? `Test price of ${probe.sale.item}${
                        probe.sale.total !== null
                          ? ` came to $${probe.sale.total.toFixed(2)}`
                          : ""
                      }`
                    : `Test price${probe.sale.item ? ` of ${probe.sale.item}` : ""} refused: ${probe.sale.error}`}
            </li>
          </ul>
        </>
      ) : null}
      <button className="reason-link" disabled={busy} onClick={onRun}>
        {busy ? "Running probe" : probe ? "Run probe again" : "Run probe"}
      </button>
    </div>
  );
}

/** T274: the studio's date, YYYY-MM-DD, for the Sales sheet. */
function studioToday(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

/* T311: the sign-in usernames this iPad has seen succeed, newest first.
 * Every read and write is wrapped: storage can be missing or refuse
 * (private mode), and the gate must work without it. */
const KNOWN_USERNAMES_KEY = "pos_signin_usernames";
const KNOWN_USERNAMES_MAX = 40;

function readKnownUsernames(): string[] {
  try {
    const raw = window.localStorage.getItem(KNOWN_USERNAMES_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed
          .filter((u): u is string => typeof u === "string" && u.length > 0 && u.length <= 120)
          .slice(0, KNOWN_USERNAMES_MAX)
      : [];
  } catch {
    return [];
  }
}

function rememberUsername(username: string): void {
  const u = username.trim();
  if (u.length < 3 || u.length > 120) return;
  try {
    const rest = readKnownUsernames().filter(
      (x) => x.toLowerCase() !== u.toLowerCase(),
    );
    window.localStorage.setItem(
      KNOWN_USERNAMES_KEY,
      JSON.stringify([u, ...rest].slice(0, KNOWN_USERNAMES_MAX)),
    );
  } catch {
    /* Nothing kept; the field still works. */
  }
}
