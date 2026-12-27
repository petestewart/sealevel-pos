"use client";

import { useCallback, useEffect, useState } from "react";

import { plainText } from "@/lib/richtext";
import {
  latestVersion,
  noteServerVersion,
  useCheckOnReturn,
  useUpdateReady,
} from "../appversion";
import { useVisualViewport } from "../viewport";
import { readTicketPayload } from "@/lib/displayticket";
import { readContractPayload } from "@/lib/displaycontract";
import { readSignupPayload } from "@/lib/displaysignup";
import { readWaiverPayload } from "@/lib/displaywaiver";
import { readPassesPayload } from "@/lib/displaypasses";

import ContractScene from "./ContractScene";
import PassesScene from "./PassesScene";
import SignupScene from "./SignupScene";
import TicketScene from "./TicketScene";
import WaiverScene from "./WaiverScene";

import type { ContractPayload } from "@/lib/displaycontract";
import type { PassesPayload } from "@/lib/displaypasses";
import type { SignupPayload } from "@/lib/displaysignup";
import type { TicketPayload } from "@/lib/displayticket";
import type { WaiverPayload } from "@/lib/displaywaiver";

/** T295: how often a paired screen asks the server what to show. */
const POLL_SCENE_MS = 3_000;

/**
 * The idle screen and the pairing exchange (T200).
 *
 * Unpaired, it asks /api/display/state for a six-digit code and the
 * SECRET that goes with it. The code is on the screen for a teacher to
 * read; the secret stays in this component's memory and never is. The
 * poll presents both, so the cookie can only be issued to the browser
 * that displayed the code, not to whoever read it over the counter.
 *
 * Paired, it holds the SSE stream open. Nothing consumes a scene yet;
 * what the stream buys today is the heartbeat, which is what the POS
 * header's connection mark reads, and the guarantee that a reload lands
 * on the server's picture rather than on this component's.
 */

interface Config {
  banner: string | null;
  dryRun: boolean;
  target: string;
}

/** T201: what the stream put on this screen, or null for idle. Only the
 *  ticket exists today; the waiver, the sign-up and the contract are
 *  items 3 to 6 and an unknown kind deliberately renders the idle screen
 *  rather than guessing. */
type Scene =
  /* T203: the ticket carries its request id now, because the APPROVE
   *  mode is answered from this screen; live and summary ignore it. */
  | {
      kind: "ticket";
      requestId: string;
      payload: TicketPayload;
      /** T241 review: the version the Approve names. */
      version?: number;
    }
  /* T202: the waiver carries its request id, because this is the first
   *  scene the STUDENT answers: completing and refusing both name it. */
  | { kind: "waiver"; requestId: string; payload: WaiverPayload }
  /* T204: the self-serve sign-up, the one scene the STUDENT puts up. */
  | { kind: "register"; requestId: string; payload: SignupPayload }
  /* T205: the membership contract, signed the way the waiver is. */
  | { kind: "contract"; requestId: string; payload: ContractPayload }
  /* T242: the student's own passes for an unpaid visit. */
  | { kind: "passes"; requestId: string; payload: PassesPayload };

/** T202: how long "Thank you" stays after a signature, on this screen's
 *  own clock. The hub sends `idle` when the teacher's iPad finalises the
 *  release, which is usually within the second; this is what keeps the
 *  student from watching the screen blink back to Ready before they have
 *  looked up. Eight seconds, the same window the summary gets. */
const THANKS_MS = 8_000;

/** T203: how long "Please start again in a moment" stands after a
 *  teacher took the screen over. A little longer than the three seconds
 *  their iPad waits before presenting, so the apology never blinks. */
const TAKEOVER_MS = 4_000;

type Pairing =
  | { state: "loading" }
  | { state: "unpaired"; code: string; secret: string; error: string | null }
  | { state: "paired"; name: string | null; durable: boolean };

/** T246: how long the idle screen must stay idle before a reload, so a
 *  scene the teacher's iPad sends straight after a cancel is not cut off
 *  half drawn (a reload lands on it anyway: the stream replays the
 *  scene on connect). */
const RELOAD_SETTLE_MS = 1_500;

/** T246: a version this screen reloaded itself for, and when, so a
 *  server answering two versions at once (old and new side by side for
 *  a moment during a deploy) cannot make it reload over and over. */
const RELOADED_KEY = "pos_display_reloaded";
const RELOAD_LOOP_MS = 2 * 60_000;

function reloadedRecently(version: string): boolean {
  try {
    const raw = sessionStorage.getItem(RELOADED_KEY);
    if (!raw) return false;
    const seen = JSON.parse(raw) as { version?: unknown; at?: unknown };
    return (
      seen.version === version &&
      typeof seen.at === "number" &&
      Date.now() - seen.at < RELOAD_LOOP_MS
    );
  } catch {
    return false;
  }
}

function markReloaded(version: string): void {
  try {
    sessionStorage.setItem(RELOADED_KEY, JSON.stringify({ version, at: Date.now() }));
  } catch {
    /* No storage: the guard is a convenience. */
  }
}

/** A code reads as three and three: it is read aloud across a counter. */
function spaced(code: string): string {
  return `${code.slice(0, 3)} ${code.slice(3)}`;
}

export default function DisplayScreen() {
  const [config, setConfig] = useState<Config | null>(null);
  const [pairing, setPairing] = useState<Pairing>({ state: "loading" });
  const [durable, setDurable] = useState(true);
  /** Whether the stream is up, so a display that lost the server says so
   *  rather than sitting there looking fine. */
  const [live, setLive] = useState(false);
  /** T201: the scene the server says is up. */
  const [scene, setScene] = useState<Scene | null>(null);
  /** T202: the thank you after a signature. Held on this screen so the
   *  student sees it whatever the server does next. */
  const [thanks, setThanks] = useState<string | null>(null);
  /** T203: the line a "Take over" leaves on the screen for a few seconds
   *  before the next scene, so a student is not simply interrupted. */
  const [notice, setNotice] = useState<string | null>(null);
  /** T241: the student picked another way to pay. When the teacher's
   *  iPad has to take the approval down to do it (cash, a gift card),
   *  this is what stands on the screen instead of a blink to Ready. */
  const [pickNotice, setPickNotice] = useState<string | null>(null);
  /* T241: the card form keeps the OS keyboard (Apple's "Scan Credit
   * Card"), so this screen publishes the visible band the way the
   * teacher's iPad does (T98). */
  useVisualViewport();
  /** T204: the self-serve sign-up's own tap, and what to say when the
   *  server will not have it (the front desk is using the screen). */
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  /* T306: opened in an ordinary Chrome tab on Android rather than from
   * the installed icon, the first touch asks for full screen, so the
   * address bar goes even then. Android only: the iPads open it from the
   * Home Screen already, and an old iPadOS is not asked anything new. A
   * refusal or an exit (a reload, the system's own gesture) costs
   * nothing, and the next touch asks again. */
  useEffect(() => {
    if (!/Android/i.test(navigator.userAgent)) return;
    const ask = () => {
      if (document.fullscreenElement) return;
      if (!window.matchMedia("(display-mode: browser)").matches) return;
      const el = document.documentElement;
      if (typeof el.requestFullscreen !== "function") return;
      el.requestFullscreen({ navigationUI: "hide" }).catch(() => undefined);
    };
    document.addEventListener("pointerdown", ask);
    return () => document.removeEventListener("pointerdown", ask);
  }, []);
  /** T246: a newer build is up on the server than this page loaded. */
  const updateReady = useUpdateReady();
  /** T246: the teacher asked for a reload ("Reload customer screen"). */
  const [reloadAsked, setReloadAsked] = useState(false);

  /* T246: which build the server runs. Read on load, every minute, when
   * the screen comes back into view, and on every stream (re)connect
   * (the stream's own `version` event, below). Needs no cookie, so an
   * unpaired screen reads it too; only a paired one acts on it. */
  const readVersion = useCallback(() => {
    fetch("/api/display/version", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => noteServerVersion(body?.version))
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    readVersion();
    const timer = setInterval(readVersion, 60_000);
    return () => clearInterval(timer);
  }, [readVersion]);
  useCheckOnReturn(readVersion);

  const startSignup = useCallback(async () => {
    setStartError(null);
    setStarting(true);
    try {
      const res = await fetch("/api/display/start", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "signup" }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setStartError(
          typeof body?.error === "string"
            ? body.error
            : "That did not start. Please ask the front desk.",
        );
      }
      /* The scene arrives on the stream, like every other scene: the
       * server's picture is the one that wins. */
    } catch {
      setStartError("No answer from the front desk. Please try again.");
    } finally {
      setStarting(false);
    }
  }, []);

  /* The banner and the mode, from the answer /api/config gives a browser
   * with no session at all: banner text, dry run and the target. */
  useEffect(() => {
    const read = () => {
      fetch("/api/config")
        .then((r) => (r.ok ? r.json() : null))
        .then((body) => {
          if (!body) return;
          setConfig({
            banner: typeof body.banner === "string" ? body.banner : null,
            dryRun: body.dryRun === true,
            target: String(body.target ?? ""),
          });
        })
        .catch(() => undefined);
    };
    read();
    const timer = setInterval(read, 60_000);
    return () => clearInterval(timer);
  }, []);

  const takeCode = useCallback(async () => {
    try {
      const res = await fetch("/api/display/state");
      const body = await res.json();
      if (body?.durable === false) setDurable(false);
      else if (body?.durable === true) setDurable(true);
      if (body?.paired === true) {
        setPairing({
          state: "paired",
          name: body.name ?? null,
          durable: body.durable !== false,
        });
        return;
      }
      if (typeof body?.code === "string" && typeof body?.secret === "string") {
        setPairing({
          state: "unpaired",
          code: body.code,
          secret: body.secret,
          error: null,
        });
      }
    } catch {
      /* The server is not answering. The poll below tries again. */
    }
  }, []);

  useEffect(() => {
    void takeCode();
  }, [takeCode]);

  /* Unpaired: poll with the code AND the secret until a teacher pairs it,
   * then take the cookie. A code that expired (five minutes) is replaced
   * rather than left on the screen looking valid. */
  useEffect(() => {
    if (pairing.state !== "unpaired") return;
    const code = pairing.code;
    const secret = pairing.secret;
    let stopped = false;
    const tick = async () => {
      try {
        const res = await fetch(
          `/api/display/state?code=${encodeURIComponent(code)}&secret=${encodeURIComponent(secret)}`,
        );
        const body = await res.json().catch(() => null);
        if (stopped) return;
        if (body?.paired === true) {
          setPairing({
            state: "paired",
            name: body.name ?? null,
            durable: body.durable !== false,
          });
          return;
        }
        if (res.status === 404 || body?.expired === true) {
          void takeCode();
        }
      } catch {
        /* Keep the code on screen and try again. */
      }
    };
    const timer = setInterval(() => void tick(), 2_000);
    /* Five minutes and one second: the code is dead by then anyway. */
    const refresh = setTimeout(() => void takeCode(), 5 * 60_000 + 1_000);
    return () => {
      stopped = true;
      clearInterval(timer);
      clearTimeout(refresh);
    };
  }, [pairing, takeCode]);

  /* Paired: hold the stream. EventSource reconnects on its own, so the
   * only job here is to say whether it is up and to fall back to the
   * pairing screen when the server no longer knows this display (a
   * restart with no database, or an unpair). */
  useEffect(() => {
    if (pairing.state !== "paired") return;
    let source: EventSource | null = null;
    let stopped = false;
    try {
      source = new EventSource("/api/display/stream");
    } catch {
      return;
    }
    const onOpen = () => setLive(true);
    /* T201: one place that turns a `present` into a scene. An unknown
     * kind is the idle screen and ONE log line: a student must never be
     * shown a half-rendered guess at something this build does not know
     * how to draw, and a teacher must not be left wondering why the
     * screen did not change. */
    let warned = "";
    const onPresent = (ev: MessageEvent) => {
      setLive(true);
      let data: { kind?: unknown; payload?: unknown } | null = null;
      try {
        const parsed: unknown = JSON.parse(ev.data);
        if (parsed && typeof parsed === "object") {
          data = parsed as { kind?: unknown; payload?: unknown };
        }
      } catch {
        return;
      }
      if (data?.kind === "waiver") {
        const waiver = readWaiverPayload(data.payload);
        const requestId =
          typeof (data as { requestId?: unknown }).requestId === "string"
            ? String((data as { requestId?: unknown }).requestId)
            : "";
        if (waiver.ok && requestId.length > 0) {
          setThanks(null);
          setNotice(null);
          setScene({ kind: "waiver", requestId, payload: waiver.value });
          return;
        }
      }
      if (data?.kind === "contract") {
        const contract = readContractPayload(data.payload);
        const requestId =
          typeof (data as { requestId?: unknown }).requestId === "string"
            ? String((data as { requestId?: unknown }).requestId)
            : "";
        if (contract.ok && requestId.length > 0) {
          setThanks(null);
          setNotice(null);
          setScene({ kind: "contract", requestId, payload: contract.value });
          return;
        }
      }
      if (data?.kind === "register") {
        const signup = readSignupPayload(data.payload);
        const requestId =
          typeof (data as { requestId?: unknown }).requestId === "string"
            ? String((data as { requestId?: unknown }).requestId)
            : "";
        if (signup.ok && requestId.length > 0) {
          setThanks(null);
          setNotice(null);
          setScene({ kind: "register", requestId, payload: signup.value });
          return;
        }
      }
      if (data?.kind === "passes") {
        const passes = readPassesPayload(data.payload);
        const requestId =
          typeof (data as { requestId?: unknown }).requestId === "string"
            ? String((data as { requestId?: unknown }).requestId)
            : "";
        if (passes.ok && requestId.length > 0) {
          setThanks(null);
          setNotice(null);
          setPickNotice(null);
          setScene({ kind: "passes", requestId, payload: passes.value });
          return;
        }
      }
      if (data?.kind === "ticket") {
        const ticket = readTicketPayload(data.payload);
        if (ticket.ok) {
          setThanks(null);
          setNotice(null);
          setPickNotice(null);
          setScene({
            kind: "ticket",
            requestId:
              typeof (data as { requestId?: unknown }).requestId === "string"
                ? String((data as { requestId?: unknown }).requestId)
                : "",
            payload: ticket.value,
            ...(typeof (data as { version?: unknown }).version === "number"
              ? { version: (data as { version: number }).version }
              : {}),
          });
          return;
        }
      }
      const kind = String(data?.kind ?? "unknown");
      if (warned !== kind) {
        warned = kind;
        console.warn(`[display] nothing here renders a ${kind} scene yet`);
      }
      setScene(null);
    };
    const onIdle = () => {
      setLive(true);
      setScene(null);
    };
    /* T203: a cancel that says `takenOver` is the teacher needing this
     * screen for somebody else. The apology stands for a few seconds and
     * the next `present` clears it; an ordinary cancel is still idle. */
    const onCancel = (ev: MessageEvent) => {
      let takenOver = false;
      try {
        const parsed: unknown = JSON.parse(ev.data);
        takenOver =
          parsed !== null &&
          typeof parsed === "object" &&
          (parsed as Record<string, unknown>).takenOver === true;
      } catch {
        /* An unreadable cancel is still a cancel. */
      }
      setLive(true);
      setScene(null);
      setThanks(null);
      setNotice(takenOver ? "Please start again in a moment." : null);
    };
    const onError = () => {
      setLive(false);
      /* T295: the scene is NOT wiped on a stream error any more. On the
       * studio's Safari 12 iPad the stream drops and reconnects, and each
       * drop took a half-typed sign-up with it; the poll below keeps the
       * screen honest instead, from the server's own answer. */
      /* A 401 means this cookie names nobody any more. Ask the server
       * what it thinks: it will hand back a fresh pairing code. */
      void fetch("/api/display/state")
        .then((r) => r.json())
        .then((body) => {
          if (stopped) return;
          if (body?.paired === false && typeof body?.code === "string") {
            setPairing({
              state: "unpaired",
              code: body.code,
              secret: String(body.secret ?? ""),
              error: null,
            });
          }
        })
        .catch(() => undefined);
    };
    /* T246: the build on the other end of the stream, sent on every
     * connect, and the teacher's "Reload customer screen". Neither
     * reloads here: the effect below waits for the idle screen. */
    const onVersion = (ev: MessageEvent) => {
      try {
        const parsed: unknown = JSON.parse(ev.data);
        if (parsed && typeof parsed === "object") {
          noteServerVersion((parsed as Record<string, unknown>).version);
        }
      } catch {
        /* An unreadable version is no version. */
      }
    };
    const onReload = () => setReloadAsked(true);

    /* T295 (Pete, the studio's older iPad on iPadOS 12.5.8: the screen
     * froze on its welcome page, "Not now" did nothing, and the front desk
     * said "Customer display is not responding"). Its stream does not
     * deliver, so the screen also ASKS, every POLL_SCENE_MS: the server
     * answers with the scene it should be showing and the newest event
     * id, and counts the ask as the display being there. The answer is
     * applied only when it is not older than the last stream event this
     * screen took (`lastSeq`) and differs from what is up (`lastKey`), so
     * on a working stream it changes nothing. */
    let lastSeq = 0;
    let lastKey = "";
    const keyOf = (event: string, raw: string): string => {
      if (event === "idle" || event === "cancel") return "idle";
      try {
        return `present:${JSON.stringify(JSON.parse(raw))}`;
      } catch {
        return `present:${raw}`;
      }
    };
    const heard =
      (event: string, handler: (ev: MessageEvent) => void) =>
      (ev: MessageEvent) => {
        const id = Number(ev.lastEventId);
        if (Number.isFinite(id) && id > lastSeq) lastSeq = id;
        lastKey = keyOf(event, typeof ev.data === "string" ? ev.data : "");
        handler(ev);
      };
    const onIdleHeard = heard("idle", onIdle);
    const onPresentHeard = heard("present", onPresent);
    const onCancelHeard = heard("cancel", onCancel);
    const poll = async () => {
      try {
        const res = await fetch("/api/display/state?scene=1", { cache: "no-store" });
        const body = await res.json().catch(() => null);
        if (stopped || !body) return;
        if (body.paired === false) {
          if (typeof body.code === "string") {
            setPairing({
              state: "unpaired",
              code: body.code,
              secret: String(body.secret ?? ""),
              error: null,
            });
          }
          return;
        }
        if (body.paired !== true || !body.scene) return;
        setLive(true);
        const seq = Number(body.seq);
        if (Number.isFinite(seq) && seq < lastSeq) return;
        const event = String(body.scene.event ?? "idle");
        const raw = JSON.stringify(body.scene.data ?? {});
        const key = keyOf(event, raw);
        if (key === lastKey) return;
        lastKey = key;
        if (Number.isFinite(seq)) lastSeq = Math.max(lastSeq, seq);
        const asEvent = { data: raw, lastEventId: "" } as unknown as MessageEvent;
        if (event === "present") onPresent(asEvent);
        else onIdle();
      } catch {
        /* The next ask, or the stream, will do. */
      }
    };
    const pollTimer = setInterval(() => void poll(), POLL_SCENE_MS);

    source.addEventListener("version", onVersion);
    source.addEventListener("reload", onReload);
    source.addEventListener("open", onOpen);
    source.addEventListener("error", onError);
    source.addEventListener("idle", onIdleHeard);
    source.addEventListener("present", onPresentHeard);
    source.addEventListener("cancel", onCancelHeard);
    return () => {
      stopped = true;
      clearInterval(pollTimer);
      source?.removeEventListener("version", onVersion);
      source?.removeEventListener("reload", onReload);
      source?.removeEventListener("open", onOpen);
      source?.removeEventListener("error", onError);
      source?.removeEventListener("idle", onIdleHeard);
      source?.removeEventListener("present", onPresentHeard);
      source?.removeEventListener("cancel", onCancelHeard);
      source?.close();
    };
  }, [pairing.state]);

  /* T246: reload for a new build, or because the teacher asked, but
   * ONLY from the paired idle screen: never over a ticket, an approval, a
   * waiver, a sign-up or a contract, never over the thank you or the
   * take-over apology, and never mid-tap on "New here? Sign up". Any of
   * those ending is a re-render of this effect, which is how "after the
   * current scene ends" happens. The pairing is a cookie, so it survives.
   * A version reload is skipped if this screen already reloaded for that
   * same version in the last two minutes; a teacher's ask always goes. */
  const idle =
    pairing.state === "paired" &&
    scene === null &&
    thanks === null &&
    notice === null &&
    pickNotice === null &&
    !starting;
  useEffect(() => {
    if (!idle) return;
    if (!reloadAsked && !updateReady) return;
    const timer = setTimeout(() => {
      const version = latestVersion();
      if (!reloadAsked) {
        if (version === null || reloadedRecently(version)) return;
        markReloaded(version);
      }
      window.location.reload();
    }, RELOAD_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [idle, reloadAsked, updateReady]);

  /* T241: and the pick's "One moment", a little longer, because the
   * teacher may be counting cash or scanning a gift card before the
   * ticket comes back. */
  useEffect(() => {
    if (pickNotice === null) return;
    const timer = setTimeout(() => setPickNotice(null), 20_000);
    return () => clearTimeout(timer);
  }, [pickNotice]);

  /* T203: and so does the take-over apology. */
  useEffect(() => {
    if (notice === null) return;
    const timer = setTimeout(() => setNotice(null), TAKEOVER_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  /* T202: the thank you leaves on its own, whether or not the server has
   * anything to say. */
  useEffect(() => {
    if (thanks === null) return;
    const timer = setTimeout(() => setThanks(null), THANKS_MS);
    return () => clearTimeout(timer);
  }, [thanks]);

  /* The banner is studio text, and the waiver and a contract's terms will
   * arrive on this screen later as Mindbody's own HTML, so everything
   * remote goes through plainText here as a matter of course. Never
   * dangerouslySetInnerHTML: this iPad is in a student's hands. */
  const banner = plainText(config?.banner ?? "");

  /* The mode mark. The "never remove the banner" rule is the teacher's,
   * but a display a teacher glances at must not lie either: a live studio
   * writing for real shows nothing here. */
  const mark =
    config === null
      ? null
      : config.target === "sandbox"
        ? "Sandbox"
        : config.dryRun
          ? "Dry run"
          : null;

  /* T201: a scene owns the middle of the screen; the banner and the mode
   * mark stay where they are, because what this iPad is pointed at is as
   * true during a sale as it is at rest. */
  const holding = notice ?? pickNotice;
  if (pairing.state === "paired" && holding !== null && scene === null) {
    return (
      <main className="display">
        {banner.length > 0 ? <p className="display-banner">{banner}</p> : null}
        <div className="display-middle">
          <h1 className="display-greeting">One moment</h1>
          <p className="display-notice">{holding}</p>
        </div>
        {mark ? <p className="display-mark">{mark}</p> : null}
      </main>
    );
  }

  if (pairing.state === "paired" && thanks !== null && scene === null) {
    return (
      <main className="display">
        {banner.length > 0 ? <p className="display-banner">{banner}</p> : null}
        <div className="display-middle">
          <h1 className="display-greeting">
            {thanks.length > 0 ? `Thank you, ${thanks}` : "Thank you"}
          </h1>
          <p className="display-lead">That is all we need.</p>
        </div>
        {mark ? <p className="display-mark">{mark}</p> : null}
      </main>
    );
  }

  if (pairing.state === "paired" && scene !== null) {
    return (
      <main className="display">
        {banner.length > 0 ? <p className="display-banner">{banner}</p> : null}
        <div className="display-scene">
          {scene.kind === "contract" ? (
            <ContractScene
              requestId={scene.requestId}
              payload={scene.payload}
              onDone={(who) => {
                /* Done with the screen the moment the server has the
                   signature; the hub's own idle (when the teacher's iPad
                   purchases) arrives behind this. */
                setScene(null);
                setThanks(who ?? "");
              }}
            />
          ) : scene.kind === "register" ? (
            <SignupScene
              requestId={scene.requestId}
              payload={scene.payload}
              onDone={(who) => {
                /* T204: the student is done with the screen the moment
                 * the server has their sign-up. The thank you is this
                 * screen's own, for the few seconds before idle. */
                setScene(null);
                setThanks(who ?? "");
              }}
            />
          ) : scene.kind === "passes" ? (
            <PassesScene requestId={scene.requestId} payload={scene.payload} />
          ) : scene.kind === "ticket" ? (
            <TicketScene
              payload={scene.payload}
              requestId={scene.requestId}
              {...(scene.version !== undefined ? { version: scene.version } : {})}
              onPicked={(words) =>
                setPickNotice(
                  words === "your card"
                    ? "Your card is with the front desk."
                    : `The front desk is switching to ${words}.`,
                )
              }
              onAnswered={(approved) => {
                /* The scene is done with the screen the moment the
                 * server has the answer; the hub's own idle (when the
                 * teacher's iPad charges, or drops the approval) comes
                 * in behind this. */
                setScene(null);
                if (approved) setThanks(plainText(scene.payload.clientFirstName ?? ""));
              }}
              onClosed={() => {
                /* T244: the student's own Close; the hub's idle follows. */
                setScene(null);
                setPickNotice(null);
              }}
            />
          ) : (
            <WaiverScene
              requestId={scene.requestId}
              payload={scene.payload}
              onDone={(who) => {
                /* The scene is done with the screen the moment the
                 * server has the signature; the hub's own `idle` (when
                 * the teacher's iPad finalises) arrives behind this. */
                setScene(null);
                setThanks(who ?? "");
              }}
            />
          )}
        </div>
        {mark ? <p className="display-mark">{mark}</p> : null}
      </main>
    );
  }

  return (
    <main className="display">
      {banner.length > 0 ? <p className="display-banner">{banner}</p> : null}
      <div className="display-middle">
        <h1 className="display-greeting">Welcome to Sealevel Hot Yoga</h1>
        {pairing.state === "unpaired" ? (
          <>
            <p className="display-lead">
              This screen is not paired yet. In Settings on the front desk
              iPad, open Customer display and enter:
            </p>
            <p className="display-code">{spaced(pairing.code)}</p>
            <p className="display-note">
              The code lasts five minutes, then a new one appears here.
            </p>
          </>
        ) : pairing.state === "paired" ? (
          <>
            <p className="display-lead">
              {live
                ? "Ready. The front desk will put anything you need to read or sign on this screen."
                : "Reconnecting to the front desk."}
            </p>
            {/* T204: the one thing a student may start themselves. It
                needs no teacher decision, and it is what keeps a new
                student out of the queue during a rush. Only when the
                stream is up: a button that cannot reach the server is
                worse than no button. */}
            {live ? (
              <button
                className="display-start"
                disabled={starting}
                onClick={() => void startSignup()}
              >
                {starting ? "One moment" : "New here? Sign up"}
              </button>
            ) : null}
            {startError ? (
              <p className="display-note" role="status">
                {startError}
              </p>
            ) : null}
            {!durable ? (
              <p className="display-note">
                This pairing is held in memory only, so a server restart will
                need it done again.
              </p>
            ) : null}
          </>
        ) : (
          <p className="display-lead">Starting up.</p>
        )}
      </div>
      {mark ? <p className="display-mark">{mark}</p> : null}
    </main>
  );
}
