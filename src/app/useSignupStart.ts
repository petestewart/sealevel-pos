"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * The teacher starts a sign-up on the customer screen (T240).
 *
 * Pete: "The customer screen should not have the 'New here?' etc ability
 * for the customer to start signing up for an account. The teacher
 * should start that process when needed." So the idle screen's own
 * button and the route behind it are gone, and this is the one way a
 * sign-up goes up: a teacher's tap, through `/api/display/present` with
 * `{kind: "register"}`, behind the device session and that teacher's
 * sign-in. The browser sends nothing else; the server builds the scene.
 *
 * ONE piece for both doors (the header's display row and walk-in
 * search's "Nobody found"), so the words and the behaviour cannot
 * drift, which is the lesson T209 paid for with the sale approval.
 *
 * It also owns what the header's display mark used to read for itself:
 * whether a screen is paired and awake. Two sources, as before: the
 * `/api/display/events` stream, which is what makes it immediate, and a
 * 30 second poll of /api/admin/display, which is what makes it right
 * when the stream is refused (nobody signed in) or dropped. Neither
 * calls Mindbody. "A sign-up is on the screen" is the SERVER's picture
 * (`signupOnScreen`), so it survives a reload and a second iPad at the
 * same counter sees it too.
 *
 * NOTHING HERE WRITES TO MINDBODY. Everything after the student's last
 * tap is the tray's, unchanged: automatic or review, the create, the
 * booking and the check-in, under the teacher's own token.
 */

export interface SignupStart {
  /** False until the first answer about the display has arrived. */
  known: boolean;
  paired: boolean;
  connected: boolean;
  name: string | null;
  /** The request id of a sign-up that is on the customer screen now. */
  up: string | null;
  /** A start or a take over is on its way. */
  working: boolean;
  /** The three seconds of a take over's apology, when Cancel still
   *  means no sign-up goes up. */
  takingOver: boolean;
  /** The screen is showing something else: Take over is offered. */
  blocked: boolean;
  /** One sentence about the last thing that happened, or null. */
  note: string | null;
  /** Why a tap would put nothing up right now, in words, or null when
   *  it would. Shown beside the control BEFORE the tap; the control is
   *  not disabled on it, because this is this iPad's last picture of
   *  the screen and the SERVER's answer to the tap is the one that
   *  counts. */
  unavailable: string | null;
  /** Put the sign-up up. Resolves true when it is on the screen. */
  start: () => Promise<boolean>;
  /** Take the sign-up back down. */
  cancel: () => void;
  /** Take the screen off whatever holds it, then put the sign-up up. */
  takeOver: () => void;
}

/** How long a line about something nobody tapped stays (an abandoned
 *  sign-up, a student's "Not now"). T207's outcome line gets the same. */
const NOTE_MS = 12_000;

export function useSignupStart(input: {
  /** `/api/display/present` sits behind `requireActor`, so a 401
   *  `reason: "staff"` is the sign-in gone, not the screen (T209). */
  onStaffSessionEnded?: () => void;
} = {}): SignupStart {
  const [display, setDisplay] = useState<{
    paired: boolean;
    connected: boolean;
    name: string | null;
  } | null>(null);
  const [up, setUp] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [takingOver, setTakingOver] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const ended = useRef(input.onStaffSessionEnded);
  ended.current = input.onStaffSessionEnded;
  const upRef = useRef<string | null>(null);
  upRef.current = up;
  const workingRef = useRef(false);
  /* Bumped by every read that starts and every tap here, so an answer
   * that was already on its way when the teacher tapped cannot put the
   * screen's state back to what it was before the tap. */
  const gen = useRef(0);
  /* Take over's own count, moved only by Cancel and by another take
   * over: the three second apology must survive a poll landing in the
   * middle of it, and must NOT survive the teacher changing their mind
   * (T209 review). */
  const takeGen = useRef(0);
  const noteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /* What the standing note is ABOUT, so it leaves when that stops being
   * true: "no screen is paired" must not sit over a screen somebody has
   * since paired, nor "showing something else" over a free one. */
  const noteAbout = useRef<"screen" | "busy" | null>(null);

  /** A line that leaves by itself, for news nobody at this iPad tapped. */
  const sayBriefly = useCallback((text: string) => {
    if (noteTimer.current !== null) clearTimeout(noteTimer.current);
    noteAbout.current = null;
    setNote(text);
    noteTimer.current = setTimeout(() => {
      noteTimer.current = null;
      setNote((held) => (held === text ? null : held));
    }, NOTE_MS);
  }, []);
  /** A line that stays until the next tap, or until what it is about
   *  stops being true: the answer to a tap. */
  const say = useCallback(
    (text: string | null, about: "screen" | "busy" | null = null) => {
      if (noteTimer.current !== null) {
        clearTimeout(noteTimer.current);
        noteTimer.current = null;
      }
      noteAbout.current = text === null ? null : about;
      setNote(text);
    },
    [],
  );
  useEffect(
    () => () => {
      if (noteTimer.current !== null) clearTimeout(noteTimer.current);
    },
    [],
  );

  const read = useCallback(() => {
    gen.current += 1;
    const mine = gen.current;
    fetch("/api/admin/display")
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => {
        if (!body || gen.current !== mine) return;
        setDisplay({
          paired: body.paired === true,
          connected: body.connected === true,
          name: typeof body.name === "string" ? body.name : null,
        });
        const id =
          typeof body.signupOnScreen === "string" ? body.signupOnScreen : null;
        setUp(id);
        /* The screen is free again (or holds a sign-up): Take over has
         * nothing left to take, and the line that offered it goes. */
        if (body.busy !== true || id !== null) {
          setBlocked(false);
          if (noteAbout.current === "busy") say(null);
        }
        if (
          body.paired === true &&
          body.connected === true &&
          noteAbout.current === "screen"
        ) {
          say(null);
        }
      })
      .catch(() => undefined);
  }, [say]);

  useEffect(() => {
    read();
    const timer = setInterval(read, 30_000);
    return () => clearInterval(timer);
  }, [read]);

  useEffect(() => {
    let source: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;
    const parse = (ev: Event): Record<string, unknown> | null => {
      try {
        const data: unknown = JSON.parse((ev as MessageEvent).data);
        return data !== null && typeof data === "object"
          ? (data as Record<string, unknown>)
          : null;
      } catch {
        return null;
      }
    };
    const open = () => {
      if (stopped) return;
      try {
        source = new EventSource("/api/display/events");
      } catch {
        return;
      }
      const mark = (connected: boolean) => (ev: Event) => {
        /* An event with no body still says which it was. */
        const data = parse(ev);
        const paired = typeof data?.paired === "boolean" ? data.paired : true;
        setDisplay((prev) => ({
          paired,
          connected,
          name: prev?.name ?? null,
        }));
        /* A screen that went away took its scene with it, as far as a
         * teacher is concerned; the read says what the server thinks. */
        read();
      };
      source.addEventListener("connected", mark(true));
      source.addEventListener("disconnected", mark(false));
      /* Another iPad at this counter put one up. */
      source.addEventListener("presented", () => read());
      source.addEventListener("completed", () => read());
      source.addEventListener("refused", (ev) => {
        const data = parse(ev);
        /* BY REQUEST ID (T205 review): a stream that reopens is replayed
         * the hub's recent events, and an earlier refusal must not be
         * said about this sign-up. */
        if (
          data?.kind === "register" &&
          upRef.current !== null &&
          data.requestId === upRef.current
        ) {
          setUp(null);
          sayBriefly("The customer tapped Not now, so the sign-up came off the screen.");
        }
        read();
      });
      source.addEventListener("cancelled", (ev) => {
        const data = parse(ev);
        if (
          data?.kind === "register" &&
          upRef.current !== null &&
          data.requestId === upRef.current
        ) {
          setUp(null);
          /* Only the one nobody tapped is worth a sentence: two minutes
           * with no touch, and the screen went back to Ready. */
          if (data.abandoned === true) {
            sayBriefly(
              "Nobody finished the sign-up, so it came off the customer screen.",
            );
          }
        }
        read();
      });
      source.addEventListener("error", () => {
        /* Refused (nobody signed in) or dropped. Close and try again in
         * fifteen seconds rather than letting EventSource hammer a 401
         * every three. */
        source?.close();
        source = null;
        if (!stopped && retry === null) {
          retry = setTimeout(() => {
            retry = null;
            open();
          }, 15_000);
        }
      });
    };
    open();
    return () => {
      stopped = true;
      if (retry !== null) clearTimeout(retry);
      source?.close();
    };
  }, [read, sayBriefly]);

  const unavailable =
    display === null
      ? null
      : !display.paired
        ? "No customer screen is paired. Pair one in Settings, or use New client."
        : !display.connected
          ? "The customer screen is not responding. Wake it up, or use New client."
          : null;

  const start = useCallback(async (): Promise<boolean> => {
    if (workingRef.current) return false;
    workingRef.current = true;
    setWorking(true);
    gen.current += 1;
    try {
      const res = await fetch("/api/display/present", {
        method: "POST",
        headers: { "content-type": "application/json" },
        /* The whole ask. The server builds the form's rules and the
         * waiver text itself and records this teacher's staff id. */
        body: JSON.stringify({ kind: "register" }),
      });
      const body = await res.json().catch(() => null);
      if (res.ok && typeof body?.requestId === "string") {
        gen.current += 1;
        setUp(body.requestId);
        setBlocked(false);
        say(null);
        return true;
      }
      if (res.status === 401 && body?.reason === "staff") {
        ended.current?.();
        say("Your sign-in has ended. Sign in again, then start the sign-up.");
        return false;
      }
      if (body?.reason === "busy") {
        if (body.holdingSignup === true) {
          /* Somebody is already signing up there: the row says so, with
           * its own Cancel, as soon as the read lands. */
          say("A sign-up is already on the customer screen.");
          read();
          return false;
        }
        setBlocked(true);
        say(
          "The customer screen is showing something else. Wait for it, or take the screen over.",
          "busy",
        );
        return false;
      }
      if (body?.reason === "unpaired" || body?.reason === "disconnected") {
        /* Said in words, and nothing else happens: the teacher's own
         * New client form is still there. */
        say(
          body.reason === "unpaired"
            ? "No customer screen is paired. Pair one in Settings, or use New client."
            : "The customer screen is not responding. Wake it up, or use New client.",
          "screen",
        );
        read();
        return false;
      }
      say(
        `The sign-up could not be started (${typeof body?.error === "string" ? body.error : `HTTP ${res.status}`}). Use New client instead.`,
      );
      return false;
    } catch (err) {
      say(
        `The sign-up could not be started (${err instanceof Error ? err.message : String(err)}). Use New client instead.`,
      );
      return false;
    } finally {
      workingRef.current = false;
      setWorking(false);
    }
  }, [read, say]);

  const cancel = useCallback(() => {
    const id = upRef.current;
    gen.current += 1;
    takeGen.current += 1;
    setUp(null);
    setBlocked(false);
    say(null);
    if (id === null) return;
    void fetch("/api/display/cancel", {
      method: "POST",
      headers: { "content-type": "application/json" },
      /* By id: a tap that lands after the student finished must not
       * take down whatever came next on that screen. */
      body: JSON.stringify({ requestId: id }),
    })
      .catch(() => undefined)
      /* The hub ends an untouched sign-up by itself either way. */
      .finally(() => read());
  }, [read, say]);

  const takeOver = useCallback(() => {
    if (workingRef.current) return;
    /* The same three seconds the waiver and the sale give the student
     * they interrupt (T203): the screen apologises, then the sign-up
     * goes up. */
    setBlocked(false);
    say("Taking the screen over. The sign-up goes up in a moment.");
    takeGen.current += 1;
    const mine = takeGen.current;
    workingRef.current = true;
    setWorking(true);
    setTakingOver(true);
    void (async () => {
      await fetch("/api/display/cancel", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ takenOver: true }),
      }).catch(() => undefined);
      await new Promise((r) => setTimeout(r, 3_000));
      workingRef.current = false;
      setWorking(false);
      setTakingOver(false);
      if (takeGen.current !== mine) return;
      await start();
    })();
  }, [say, start]);

  return {
    known: display !== null,
    paired: display?.paired === true,
    connected: display?.connected === true,
    name: display?.name ?? null,
    up,
    working,
    takingOver,
    blocked,
    note,
    unavailable,
    start,
    cancel,
    takeOver,
  };
}
