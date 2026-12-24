import { createHash } from "node:crypto";

import { NextResponse } from "next/server";

import {
  actorFields,
  requireActor,
  runAsActor,
  staffSessionEndedResponse,
} from "@/lib/actor";
import { requireSession } from "@/lib/auth";
import { readBirthDate } from "@/lib/birthdate";
import {
  createClient,
  findExistingClient,
  isDuplicateClientError,
  matchFields,
  reactivateClient,
  readTextOptInStuck,
  requiredClientFields,
  type NewClientInput,
} from "@/lib/clients";
import {
  beginFinalisation,
  loadRequest,
  releaseFinalisation,
} from "@/lib/display";
import { readSignupResult } from "@/lib/displaysignup";
import { fileFormulaNote } from "@/lib/formulanote";
import type { StaffSession } from "@/lib/staffsession";
import { getWaiver } from "@/lib/waiver";
import { finaliseWaiver } from "@/lib/waiverfinalise";

export const dynamic = "force-dynamic";

/**
 * T59b: a new client signed up at the counter. Pete: "first name, last
 * name, email, phone. Nothing else." The email opt-in rides the same
 * form as T53's two checkboxes.
 *
 * GET: what Mindbody requires of a new client here
 * (`/client/requiredclientfields`), read once when the form opens, and
 * which of those the form has no input for. A read, behind the device
 * session, on the service account like every read.
 *
 * POST: the create. Same guard order as every write: the device session,
 * then the T50 sign-in (no teacher, no write, 401 `reason: "staff"`),
 * then the body. Under the teacher's own token with the one loud
 * fallback (runAsActor), through mindbody() so dry run and the write
 * guard apply; with no client id to name, the guard suppresses every
 * create, and the answer says so. A duplicate (Mindbody's rule: same
 * first, last and email) is answered in plain words with a 409, so the
 * teacher searches for the existing person instead of making a second.
 *
 * T204: the same route finishes a SELF-SERVE sign-up. The body may
 * carry a `displayRequestId`, which is a HANDLE and nothing else: the
 * form is still the body's (the teacher may fix "jon" to "John" before
 * tapping Create, and reading the name back is the whole point of the
 * tap), while the consent as the student answered it and the signature
 * they drew come from the server's own store. On success, and with no
 * second tap, the same route continues into the waiver finalisation for
 * the client id that now exists (src/lib/waiverfinalise.ts, shared with
 * /api/waiver-agree). A duplicate leaves the request UNCONSUMED, so the
 * sign-up stays in the tray while the teacher searches for the person
 * who already exists.
 *
 * T206: the body may also carry a `birthDate` (`YYYY-MM-DD`), which
 * both forms ask for only when the site's own required list names it
 * (src/lib/birthdate.ts). On the display path it is the TEACHER's value
 * that is sent, like the name: the modal is prefilled from the stored
 * sign-up and the teacher may correct it before Create.
 *
 * Body: { firstName, lastName: string (1..60); email?: string;
 *         phone?: string; birthDate?: string; sendAccountEmails,
 *         sendPromotionalEmails: boolean; displayRequestId?: string }
 * Answer: { ok, clientId, client, suppressed, waiver?, textOptInStuck?,
 *           ...actorFields }
 */

const NAME_MAX = 60;
const CONTACT_MAX = 100;
/* Plausible, not RFC-complete: something, an @, something with a dot.
 * Mindbody validates the address itself and says so. */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/* Digits with the punctuation people type around them: spaces, dots,
 * dashes, brackets, a leading plus. At least seven digits. */
const PHONE_RE = /^\+?[\d\s().-]+$/;

export async function GET(request: Request) {
  const denied = requireSession(request);
  if (denied) return denied;
  try {
    const fields = await requiredClientFields();
    return NextResponse.json(fields);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 502 },
    );
  }
}

function bad(message: string) {
  return NextResponse.json({ error: message }, { status: 400 });
}

function cleanName(v: unknown, label: string): string | NextResponse {
  if (typeof v !== "string" || !v.trim()) return bad(`${label} is required.`);
  const name = v.trim().replace(/\s+/g, " ");
  if (name.length > NAME_MAX) {
    return bad(`${label} is too long (${NAME_MAX} characters at most).`);
  }
  return name;
}

export async function POST(request: Request) {
  const denied = requireSession(request);
  if (denied) return denied;
  /* T50: no staff session, no write. Before the body is read. */
  const staff = await requireActor(request);
  if (staff.denied) return staff.denied;
  const { session } = staff;

  let payload: any;
  try {
    payload = await request.json();
  } catch {
    return bad("A JSON body is required.");
  }

  /* T208: "Use their existing account". Nobody is created: the teacher
   * accepted the match this route itself found when Mindbody refused
   * the create, so the only thing left of the sign-up is the waiver the
   * student already signed, filed against the account that exists. */
  if (payload?.useExistingClientId !== undefined) {
    return useExisting(payload, session);
  }

  const firstName = cleanName(payload?.firstName, "First name");
  if (firstName instanceof NextResponse) return firstName;
  const lastName = cleanName(payload?.lastName, "Last name");
  if (lastName instanceof NextResponse) return lastName;

  let email: string | null = null;
  if (payload?.email !== undefined && payload?.email !== null) {
    if (typeof payload.email !== "string") return bad("email must be a string.");
    const e = payload.email.trim();
    if (e) {
      if (e.length > CONTACT_MAX || !EMAIL_RE.test(e)) {
        return bad("That email address does not look right.");
      }
      email = e;
    }
  }
  let phone: string | null = null;
  if (payload?.phone !== undefined && payload?.phone !== null) {
    if (typeof payload.phone !== "string") return bad("phone must be a string.");
    const ph = payload.phone.trim();
    if (ph) {
      const digits = ph.replace(/\D/g, "");
      if (ph.length > CONTACT_MAX || !PHONE_RE.test(ph) || digits.length < 7) {
        return bad("That phone number does not look right.");
      }
      phone = ph;
    }
  }
  /* T206: the fifth field, when the site asks for one. Validated
   * whenever it is sent and never required here: which sites demand it
   * is Mindbody's own list, and Mindbody's refusal names it in words. */
  const birth = readBirthDate(payload?.birthDate);
  if (!birth.ok) {
    return bad(
      birth.error === "birthDate must be a string"
        ? "birthDate must be a string."
        : `${birth.error[0]?.toUpperCase() ?? ""}${birth.error.slice(1)}.`,
    );
  }
  for (const key of ["sendAccountEmails", "sendPromotionalEmails"] as const) {
    if (typeof payload?.[key] !== "boolean") {
      return bad(`${key} must be a boolean.`);
    }
  }
  const input: NewClientInput = {
    firstName,
    lastName,
    email,
    phone,
    sendAccountEmails: payload.sendAccountEmails,
    sendPromotionalEmails: payload.sendPromotionalEmails,
    ...(birth.value === null ? {} : { birthDate: birth.value }),
  };

  /* T204: the sign-up the customer screen took, when this Create is
   * finishing one. Claimed synchronously for the WHOLE create plus
   * waiver (T202 review's rule: no await between the check and the
   * mark), and released in the finally below whatever happens. */
  let claimed: string | null = null;
  const handle =
    typeof payload?.displayRequestId === "string"
      ? payload.displayRequestId.trim()
      : "";
  let signed:
    | { requestId: string; png: Buffer; sha256: string; agreedAt: string }
    | null = null;
  let waiverSha = "";
  let textWanted = false;

  try {
    if (handle.length > 0) {
      if (!beginFinalisation(handle)) {
        return NextResponse.json(
          { error: "That sign-up is already being created.", inFlight: true },
          { status: 409 },
        );
      }
      claimed = handle;
      const held = await loadRequest(handle);
      if (
        held === null ||
        held.kind !== "register" ||
        held.initiator !== "display" ||
        held.status !== "completed" ||
        held.consumedAt !== null ||
        Date.now() >= held.expiresAt
      ) {
        return NextResponse.json(
          {
            error:
              "That sign-up is no longer waiting. Ask them to sign up again on the customer screen, or create them here.",
          },
          { status: 409 },
        );
      }
      /* Review fix (T204): the stored result is re-read against the
       * moment it was STORED, not now. Its `agreedAt` window is an
       * hour (T202's reader) and a sign-up waits in the tray for four,
       * so anchoring this to Date.now() made every sign-up older than
       * an hour unfinishable while it still showed in the tray and in
       * search. It was already validated as fresh when the student
       * tapped agree; what is checked here is the shape. */
      /* The stored result is read for its SHAPE here, with no
       * required-field list: what the site demands was checked when the
       * student answered, and the birth date that reaches Mindbody is
       * the teacher's own (the body above), which they may have
       * corrected. A site whose list changed in between must not strand
       * a sign-up that is already signed. */
      const stored = readSignupResult(
        held.result ?? {},
        held.completedAt ?? Date.now(),
      );
      if (!stored.ok) {
        return NextResponse.json(
          { error: `That sign-up could not be read (${stored.error}).` },
          { status: 409 },
        );
      }
      /* The wording the student actually read, against the wording the
       * studio serves NOW. An edit in between means nobody agreed to
       * what is on file, so nothing is written -- the same rule
       * /api/waiver-agree applies to a signature from the display. */
      const waiver = await getWaiver();
      if (held.private.textSha256 !== waiver.sha256) {
        return NextResponse.json(
          {
            error:
              "The waiver text changed while they were signing up. Ask them to read and sign it again.",
          },
          { status: 409 },
        );
      }
      waiverSha = waiver.sha256;
      signed = {
        requestId: held.id,
        png: stored.png,
        /* Hashed from the BYTES here, never read off the stored
         * result: the receipt's figure names what was actually filed. */
        sha256: createHash("sha256").update(stored.png).digest("hex"),
        agreedAt: stored.value.agreedAt,
      };
      /* The consent is the STUDENT's answer, as recorded, not whatever
       * the teacher's browser sent back with the form. Each box sets
       * all three flags of its channel; the text ones ride the create
       * because that is the one call that may honour them (D-B3). */
      textWanted = stored.value.consent.text;
      input.sendAccountEmails = stored.value.consent.email;
      input.sendPromotionalEmails = stored.value.consent.email;
      input.sendScheduleEmails = stored.value.consent.email;
      input.sendAccountTexts = textWanted;
      input.sendPromotionalTexts = textWanted;
      input.sendScheduleTexts = textWanted;
    }

    const run = await runAsActor(session, "/api/client-create", (actor) =>
      createClient(input, actor),
    );
    const client = run.result.client;
    if (signed === null || client === null) {
      /* T59b's answer, unchanged. A suppressed create has no client id,
       * so there is nothing to release a waiver against and the
       * sign-up is deliberately left unconsumed. */
      return NextResponse.json({
        ok: true,
        clientId: client?.id ?? null,
        client,
        suppressed: run.result.suppressed,
        ...actorFields(run),
      });
    }

    /* D-B3, as far as it can be answered without the probe having run:
     * did the text flags stick? A read back of the client we just made,
     * on the service account like every read. */
    const textOptInStuck = textWanted
      ? await readTextOptInStuck(client.id)
      : null;

    /* The waiver, for the client who now exists, with no second tap.
     * Every rule is waiverfinalise.ts's and is shared with
     * /api/waiver-agree: the release under the teacher's token, the
     * receipt row with the signature, the best-effort document upload,
     * the Notes line, and the handle spent LAST. */
    const waiver = await finaliseWaiver({
      clientId: client.id,
      session,
      route: "/api/client-create",
      waiverSha256: waiverSha,
      signed,
      currentNotes: client.notes ?? "",
    });

    /* The text opt-in Mindbody did not keep is never silently dropped:
     * it becomes a T62-signed entry in the client's Notes so a human can
     * set it. Only on EVIDENCE (`false`, read back), never on a read
     * that could not answer. Filed after the waiver's own Notes append,
     * since the helper reads the field before writing it whole. */
    let textNoted = false;
    if (textWanted && textOptInStuck === false) {
      const note = await fileFormulaNote({
        session,
        clientId: client.id,
        note:
          "Asked for text messages when signing up on the customer screen. " +
          "Mindbody did not keep the text opt-in, so please set it by hand on their profile.",
        route: "/api/client-create",
        logTag: "[signup]",
      });
      textNoted = note.via !== null;
    }

    return NextResponse.json({
      ok: true,
      clientId: client.id,
      client: waiver.notes === null ? client : { ...client, notes: waiver.notes },
      suppressed: run.result.suppressed,
      textOptInStuck,
      textNoted,
      waiver: {
        signed: true,
        agreed: waiver.agreed,
        suppressed: waiver.suppressed,
        documentFiled: waiver.documentFiled,
        documentReason: waiver.documentReason,
        receiptNoted: waiver.receiptNoted,
        receiptReason: waiver.receiptReason,
        signatureSha256: waiver.signatureSha256,
      },
      ...actorFields(run),
    });
  } catch (err) {
    /* T50 review: the teacher's token died under this write; the gate
     * comes back and nothing was created. */
    const gone = staffSessionEndedResponse(err);
    if (gone) return gone;
    if (isDuplicateClientError(err)) {
      /* T208: say WHO. Pete's second drive: "if we think they already
       * exist, the teacher should have a UI that very obviously states
       * that instead of going to 'New client'." One search, on the
       * typed email or the whole name, and the answer carries the match
       * so the screen can put the two people side by side. The email
       * and the phone are what a teacher already reads off a profile,
       * and this answer only reaches a signed-in teacher's browser
       * behind the device session. */
      const found = await findExistingClient({
        firstName: input.firstName,
        lastName: input.lastName,
        email: input.email,
      });
      return NextResponse.json(
        {
          error:
            found?.archived === true
              ? "Mindbody already has a client with this name and email: " +
                `it looks like ${found.name}, whose account is archived. ` +
                "Search for them and tap Reactivate."
              : "Mindbody already has a client with this name and email. " +
                "Search for them instead.",
          duplicate: true,
          match: found === null ? null : matchFields(found),
        },
        { status: 409 },
      );
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 502 },
    );
  } finally {
    if (claimed !== null) releaseFinalisation(claimed);
  }
}

/**
 * T208: "Use their existing account".
 *
 * The teacher looked at the two people side by side and said they are
 * the same person, so **nothing is created**: `addclient` is never
 * called. What is left of the sign-up is the waiver the student signed
 * on the customer screen, and it is filed against the account that
 * already exists, through the same `finaliseWaiver` every other path
 * uses -- the release under the teacher's token, the receipt row, the
 * document copy, the Notes line -- under ONE `beginFinalisation` claim,
 * with the handle spent last.
 *
 * The client id is NOT taken on trust. A browser could name any id, so
 * the server looks the duplicate up again from the form AS STORED, the
 * same one search it did when it answered the 409, and refuses an id
 * that is not the match it found. (The alternative, storing the match
 * on the request's private half, would mean a second writer for that
 * column; recomputing costs one metered read on a tap a teacher makes
 * once per sign-up.)
 *
 * Body: { displayRequestId: string, useExistingClientId: string,
 *          form?: { firstName, lastName, email } -- the form the
 *          REFUSED create carried, which is what the match is
 *          recomputed from (T208 review) }
 * Answer: { ok, clientId, existing: true, client, waiver, ...actorFields }
 */
async function useExisting(payload: any, session: StaffSession | null) {
  const clientId =
    typeof payload?.useExistingClientId === "string"
      ? payload.useExistingClientId.trim()
      : "";
  if (clientId.length === 0) {
    return bad("useExistingClientId must be a client id.");
  }
  const handle =
    typeof payload?.displayRequestId === "string"
      ? payload.displayRequestId.trim()
      : "";
  if (handle.length === 0) {
    return bad("useExistingClientId needs the sign-up it is finishing.");
  }
  if (!beginFinalisation(handle)) {
    return NextResponse.json(
      { error: "That sign-up is already being created.", inFlight: true },
      { status: 409 },
    );
  }
  try {
    const held = await loadRequest(handle);
    if (
      held === null ||
      held.kind !== "register" ||
      held.initiator !== "display" ||
      held.status !== "completed" ||
      held.consumedAt !== null ||
      Date.now() >= held.expiresAt
    ) {
      return NextResponse.json(
        {
          error:
            "That sign-up is no longer waiting. Ask them to sign up again on the customer screen, or create them here.",
        },
        { status: 409 },
      );
    }
    /* The form as the STUDENT typed it, anchored to when it was stored
     * (T204's review fix). The SIGNATURE and the consent come from
     * here, always. */
    const stored = readSignupResult(held.result ?? {}, held.completedAt ?? Date.now());
    if (!stored.ok) {
      return NextResponse.json(
        { error: `That sign-up could not be read (${stored.error}).` },
        { status: 409 },
      );
    }
    /**
     * T208 review: the match has to be recomputed from **the same form
     * the refused create was sent**, not from the stored one.
     *
     * In review mode the teacher corrects a name or an email before
     * Create, Mindbody refuses on the CORRECTED values, and the 409's
     * match was found from them; recomputing from the student's own
     * typing could then find nobody, or somebody else, and refuse
     * "Use their existing account" every time. In automatic mode
     * nobody corrects anything and the two forms are the same.
     *
     * The body's form is acceptable evidence here because it buys a
     * caller nothing: this route still refuses any id that is not a
     * match the SERVER itself computed, and the only write behind it is
     * a waiver release that a signed-in teacher can already make for
     * any client through /api/waiver-agree, against a client they can
     * already book.
     */
    const sent =
      payload?.form !== null && typeof payload?.form === "object"
        ? (payload.form as Record<string, unknown>)
        : null;
    const str = (v: unknown, fallback: string) =>
      typeof v === "string" && v.trim() !== "" ? v.trim() : fallback;
    const lookFor = {
      firstName: str(sent?.firstName, stored.value.form.firstName),
      lastName: str(sent?.lastName, stored.value.form.lastName),
      email:
        sent === null
          ? stored.value.form.email
          : typeof sent.email === "string" && sent.email.trim() !== ""
            ? sent.email.trim()
            : null,
    };
    const match = await findExistingClient(lookFor);
    if (match === null || match.id !== clientId) {
      return NextResponse.json(
        {
          error:
            "That is not the account Mindbody matched them to. Search for them instead.",
        },
        { status: 409 },
      );
    }
    const waiverText = await getWaiver();
    if (held.private.textSha256 !== waiverText.sha256) {
      return NextResponse.json(
        {
          error:
            "The waiver text changed while they were signing up. Ask them to read and sign it again.",
        },
        { status: 409 },
      );
    }
    /* T307: an archived match is made active first, on the same tap and
     * under the same teacher: the button said so. A refusal throws, and
     * nothing after it runs, so the sign-up stays waiting; a retry finds
     * them active and goes straight to the waiver. A suppressed one
     * carries on, since the waiver below is suppressed the same way and
     * says so itself. */
    const woken = match.archived
      ? await runAsActor(session, "/api/client-create", (actor) =>
          reactivateClient(match.id, match.mindbodyId, actor),
        )
      : null;
    /* The notes the search row carried, which since main's T116 only
     * decide whether the receipt's record says they differed: the
     * finalisation reads Mindbody's own notes at the moment it appends. */
    const currentNotes = match.notes ?? null;
    const waiver = await finaliseWaiver({
      clientId,
      session,
      route: "/api/client-create",
      waiverSha256: waiverText.sha256,
      signed: {
        requestId: held.id,
        png: stored.png,
        sha256: createHash("sha256").update(stored.png).digest("hex"),
        agreedAt: stored.value.agreedAt,
      },
      currentNotes,
    });
    console.log(
      `[signup] ${handle} finished against existing client ${clientId} by staff=${session?.staffId ?? "none"}`,
    );
    return NextResponse.json({
      ok: true,
      clientId,
      existing: true,
      client: {
        ...(woken?.result.client ?? match),
        ...(waiver.notes === null ? {} : { notes: waiver.notes }),
      },
      suppressed: null,
      reactivated: woken !== null && woken.result.suppressed === null,
      waiver: {
        signed: true,
        agreed: waiver.agreed,
        suppressed: waiver.suppressed,
        documentFiled: waiver.documentFiled,
        documentReason: waiver.documentReason,
        receiptNoted: waiver.receiptNoted,
        receiptReason: waiver.receiptReason,
        signatureSha256: waiver.signatureSha256,
      },
      ...(woken === null ? {} : actorFields(woken)),
      ...actorFields(waiver.run),
    });
  } catch (err) {
    const gone = staffSessionEndedResponse(err);
    if (gone) return gone;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 502 },
    );
  } finally {
    releaseFinalisation(handle);
  }
}
