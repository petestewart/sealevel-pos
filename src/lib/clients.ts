import { birthDateForMindbody, isBirthDateField } from "./birthdate";
import {
  CLIENT_ID_READ_LIMIT,
  ambiguousClientMessage,
  logClientPick,
  pickClientRecord,
} from "./clientrecord";
import {
  updateClientAudited,
  type ClientBefore,
  type ClientWriteKind,
} from "./clientaudit";
import { mindbody, type Actor } from "./mindbody";

/**
 * Client search, straight through to Mindbody's own `searchText`.
 *
 * There was an in-memory index here: every client paged into memory at
 * server start, searched locally, instant and free per query. It was
 * deleted, and the reasoning is worth keeping so it does not get rebuilt
 * by reflex.
 *
 * - The warm-up cost ~30 metered API calls on every server start and every
 *   six hours after, to save calls on maybe a hundred searches a day. It
 *   plausibly cost more calls than it saved.
 * - A six-hour-old index cannot contain a client created ten minutes ago,
 *   and a brand-new client is exactly who a teacher searches for at the
 *   counter. The index was stalest about the case it most needed to serve.
 * - `searchText` answers in 400-900ms, which measured fast enough in the
 *   hand. The latency win was real but not worth the other two.
 *
 * If search ever needs to be instant, the answer is probably a warm cache
 * of RECENT clients rather than all of them.
 */

/**
 * The three free-text client fields this app may edit, and the ONLY three:
 * the whitelist is enforced server-side (in /api/client-field and by this
 * module's types), never trusted from a browser. All three are plain
 * strings on the Client record per docs/mindbody-openapi/client.yml --
 * `Notes`, `RedAlert` (~line 6339) and `YellowAlert` (~line 6343) sit on
 * `ClientWithSuspensionInfo`, which is exactly the schema
 * `UpdateClientRequest.Client` references (~line 7076), so all three are
 * writable through the same envelope.
 */
export const EDITABLE_CLIENT_FIELDS = [
  "Notes",
  "RedAlert",
  "YellowAlert",
] as const;

export type EditableClientField = (typeof EDITABLE_CLIENT_FIELDS)[number];

/**
 * Save ONE free-text field on a client record: `POST /client/updateclient`
 * (spec: docs/mindbody-openapi/client.yml, `UpdateClientRequest`).
 *
 * The envelope is `{Client: {...}}` with flags alongside, and two of the
 * spec's facts shape this payload:
 *
 * - The payload is SURGICAL, deliberately: per the schema, "any specified
 *   values are updated", so every field present on the nested Client is a
 *   field this call may overwrite. It sends the client's `Id` (the lookup
 *   key) and the ONE whitelisted field and NOTHING else -- one field per
 *   save, never `Liability` (the one-line waiver write the design doc
 *   restricts to recordLiabilityRelease below), never names, never
 *   contact fields.
 * - `CrossRegionalUpdate` is documented as DEFAULTING TO TRUE, which would
 *   propagate the edit to every site in the region where the client has a
 *   profile. Sent as `false` explicitly: a counter note belongs to this
 *   studio.
 *
 * `Test`, `NewId` and `LeadChannelId` are omitted as unneeded. The
 * clientId rides mindbody()'s options for the POS_WRITE_CLIENT_IDS guard
 * (the body nests it under Client, where the guard's body sniffing does
 * not look); under dry run or the guard the caller is told which fired.
 */
export async function updateClientField(
  clientId: string,
  field: EditableClientField,
  value: string,
  /** T49: the signed-in teacher to save as, when there is one. */
  actor?: Actor | null,
  /** T116: how the write is recorded. `before` is a read the caller
   *  already made, so it is not made twice. */
  audit: {
    kind?: ClientWriteKind;
    before?: ClientBefore | null;
    uniqueId?: number | null;
    note?: string | null;
  } = {},
): Promise<{ suppressed: "dry-run" | "write-guard" | null }> {
  const res = await updateClientAudited({
    kind: audit.kind ?? "field",
    clientId,
    fields: { [field]: value },
    actor: actor ?? null,
    uniqueId: audit.uniqueId ?? null,
    before: audit.before ?? null,
    note: audit.note ?? null,
  });
  if (res?.DryRun) return { suppressed: "dry-run" };
  if (res?.WriteSuppressed) return { suppressed: "write-guard" };
  return { suppressed: null };
}

/**
 * T53: the email opt-in, written from the counter (Pete: "a teacher can
 * ask them if they want to opt in to emails and receive an email
 * receipt"). The three EMAIL consent flags are the only ones Mindbody
 * lets an API caller set: `SendAccountEmails`, `SendPromotionalEmails`
 * and `SendScheduleEmails` are "editable" on ClientWithSuspensionInfo
 * (client.yml:5286-5306), while the three text flags say "cannot be
 * updated by developers. If included in a request, it is ignored", so
 * they are not in this type and can never be sent.
 *
 * Same surgical envelope as updateClientField: the id, ONLY the flags
 * the caller decided, `CrossRegionalUpdate: false`, nothing else, since
 * updateclient overwrites whatever it is given. An empty `flags` is
 * refused here rather than sent as a no-op write.
 */
export interface ConsentFlags {
  SendAccountEmails?: boolean;
  SendPromotionalEmails?: boolean;
  SendScheduleEmails?: boolean;
}

export const CONSENT_EMAIL_FLAGS = [
  "SendAccountEmails",
  "SendPromotionalEmails",
  "SendScheduleEmails",
] as const;

export async function updateClientConsent(
  clientId: string,
  flags: ConsentFlags,
  actor?: Actor | null,
): Promise<{ suppressed: "dry-run" | "write-guard" | null }> {
  const sent: Record<string, boolean> = {};
  for (const key of CONSENT_EMAIL_FLAGS) {
    if (typeof flags[key] === "boolean") sent[key] = flags[key];
  }
  if (Object.keys(sent).length === 0) {
    throw new Error("updateClientConsent needs at least one email flag.");
  }
  const res = await updateClientAudited({
    kind: "consent",
    clientId,
    fields: sent,
    actor: actor ?? null,
  });
  if (res?.DryRun) return { suppressed: "dry-run" };
  if (res?.WriteSuppressed) return { suppressed: "write-guard" };
  return { suppressed: null };
}

/** The notes save, as the one-field write above. Kept named because the
 *  waiver receipt append (/api/waiver-agree) is a NOTES write by design
 *  and should read as one at its call site. */
export async function updateClientNotes(
  clientId: string,
  notes: string,
  actor?: Actor | null,
  /** T116: which append this is, and the read it started from. */
  audit: {
    kind: ClientWriteKind;
    before?: ClientBefore | null;
    note?: string | null;
  } = { kind: "field" },
): Promise<{ suppressed: "dry-run" | "write-guard" | null }> {
  return updateClientField(clientId, "Notes", notes, actor, audit);
}

/**
 * T62: the client's current `Notes`, for a server-side append. The
 * waiver receipt takes the row's notes from the browser; the record that
 * falls back from a Formula Note (src/lib/formulanote.ts) has no row in
 * hand and reads them itself, one `/client/clients?clientIds=` call,
 * because `updateclient` writes the field whole and an append must start
 * from what is there. Empty string when the client has none; throws when
 * the read fails or the client is not found, so the caller never writes
 * over notes it did not see.
 */
export async function readClientNotes(
  clientId: string,
): Promise<{ notes: string; uniqueId: number | null }> {
  /* T114: never `limit=1`. Two Mindbody records can share one client id,
   * and `updateclient` writes `Notes` WHOLE to whichever record Mindbody
   * resolves the id to. Reading one record's notes and writing them back
   * under the shared id could put one person's notes over another's, so
   * a shared id refuses the append, with or without a UniqueId: nothing
   * here can steer which record the WRITE lands on. The caller
   * (formulanote.ts) reports the refusal as a record that did not file,
   * which it already does for any failure. */
  const body = await mindbody(
    `/client/clients?clientIds=${encodeURIComponent(clientId)}` +
      `&limit=${CLIENT_ID_READ_LIMIT}`,
  );
  const total = body?.PaginationResponse?.TotalResults;
  const pick = pickClientRecord<any>(
    body?.Clients ?? [],
    clientId,
    null,
    typeof total === "number" ? total : null,
  );
  logClientPick("notes append", clientId, null, pick);
  if (pick.outcome === "ambiguous") {
    throw new Error(
      `${ambiguousClientMessage(clientId, pick.records)} The note was not ` +
        `written, since it could land over the other record's notes.`,
    );
  }
  const row = pick.row;
  if (!row) throw new Error(`client ${clientId} not found`);
  /* T116: the UniqueId rides along for the write's record. */
  return {
    notes: typeof row.Notes === "string" ? row.Notes : "",
    uniqueId: typeof row.UniqueId === "number" ? row.UniqueId : null,
  };
}

/**
 * T202: the client's FIRST name, for the greeting on the customer
 * display. Read on the server from the same `/client/clients` call
 * `readClientNotes` uses, because the display's scene is built server
 * side: the teacher's browser may pass a hint, and the server decides.
 * Null when Mindbody has no first name on the row, and never throws --
 * a greeting is not worth failing a waiver over, and the scene reads
 * "Welcome" without one.
 */
export async function readClientFirstName(
  clientId: string,
): Promise<string | null> {
  try {
    const body = await mindbody(
      `/client/clients?clientIds=${encodeURIComponent(clientId)}&limit=1`,
    );
    const row = (body?.Clients ?? []).find(
      (c: { Id?: unknown }) => String(c?.Id ?? "") === clientId,
    );
    const first = typeof row?.FirstName === "string" ? row.FirstName.trim() : "";
    return first.length > 0 ? first.slice(0, 40) : null;
  } catch {
    return null;
  }
}

/**
 * T202: file a document on the client's Documents page,
 * `POST /client/uploadclientdocument` (docs/mindbody-openapi/client.yml:
 * 3633; `UploadClientDocumentRequest` is `{ClientId, File}` and
 * `ClientDocument` is `{FileName, MediaType, Buffer}` where Buffer is a
 * Base64 string of the file's bytes, 4MB cap).
 *
 * This is how the waiver signature reaches Mindbody: a waiver has no
 * signature field anywhere on the client (only a contract does), so the
 * image travels as a document or not at all. BEST EFFORT by contract --
 * the caller files it after the release has already landed and reports
 * a failure rather than failing the agreement, because the database row
 * is the original and this is the copy.
 *
 * Through mindbody() with the client id in the options, so dry run and
 * the write guard apply to it as to any write, and under the teacher's
 * own token like the release it follows.
 *
 * UNVERIFIED LIVE: the encoding is the vendored spec's, and probe D-B1
 * (scripts/probe-upload-document.ts) is written and has not been run.
 */
export async function uploadClientDocument(
  clientId: string,
  file: { fileName: string; mediaType: string; buffer: Buffer },
  actor?: Actor | null,
): Promise<{ suppressed: "dry-run" | "write-guard" | null; fileName: string | null }> {
  const res = await mindbody("/client/uploadclientdocument", {
    method: "POST",
    body: {
      ClientId: clientId,
      File: {
        FileName: file.fileName,
        MediaType: file.mediaType,
        Buffer: file.buffer.toString("base64"),
      },
    },
    clientId,
    ...(actor ? { actor } : {}),
  });
  if (res?.DryRun) return { suppressed: "dry-run", fileName: null };
  if (res?.WriteSuppressed) return { suppressed: "write-guard", fileName: null };
  return {
    suppressed: null,
    fileName: typeof res?.FileName === "string" ? res.FileName : file.fileName,
  };
}

/**
 * Record a liability release: `POST /client/updateclient` with
 * `LiabilityRelease: true` (T18, Pete's recorded reversal of the T6 "no
 * tap path marks a waiver signed" rule -- Mindbody's own POS shows the
 * waiver text with a staff-tappable Resolve, and this matches it).
 *
 * Spec-verified in docs/mindbody-openapi/client.yml: `UpdateClientRequest`
 * holds `{Client, Test, CrossRegionalUpdate, NewId, LeadChannelId}`, and
 * `LiabilityRelease` is a boolean ON THE NESTED CLIENT
 * (`ClientWithSuspensionInfo.LiabilityRelease`), not top-level on the
 * request. Per its schema description, passing `true` sets
 * `Liability.IsReleased`, stamps `AgreementDate` in the business's time
 * zone, and records `ReleasedBy` as the calling staff member. The
 * `Liability` sub-object itself is never sent: the flag is the documented
 * write path and anything more would overwrite fields Mindbody owns.
 *
 * Same surgical discipline as updateClientNotes above, for the same
 * reason: updateclient overwrites whatever the payload carries, so this
 * sends the id, the flag, `CrossRegionalUpdate: false`, and nothing else
 * -- never Notes (the receipt append is a separate call through
 * updateClientNotes). The clientId rides mindbody()'s options for the
 * POS_WRITE_CLIENT_IDS guard; suppression is reported, never dressed as
 * success. The CALLER must only invoke this after the real waiver text
 * was shown and read to the end -- that gate lives in the dialog, and
 * this function is deliberately not reachable from anywhere else.
 */
export async function recordLiabilityRelease(
  clientId: string,
  /** T49: the signed-in teacher to release as, when there is one; the
   *  schema says `ReleasedBy` records the calling staff member, which
   *  is exactly what a teacher's token changes. */
  actor?: Actor | null,
): Promise<{ suppressed: "dry-run" | "write-guard" | null }> {
  const res = await updateClientAudited({
    kind: "waiver-release",
    clientId,
    fields: { LiabilityRelease: true },
    actor: actor ?? null,
  });
  if (res?.DryRun) return { suppressed: "dry-run" };
  if (res?.WriteSuppressed) return { suppressed: "write-guard" };
  return { suppressed: null };
}

export interface SearchResult {
  id: string;
  name: string;
  email: string | null;
  /** MobilePhone, else HomePhone, else WorkPhone; null when none. With
   *  the email it is the small line under a search result's name (T42):
   *  the studio has duplicate names, and this is how Mindbody's own
   *  search tells them apart. */
  phone: string | null;
  /**
   * Context carried FREE from the search: `searchText` returns full Client
   * records, so the same fields the roster's batched lookup extracts ride
   * along at zero extra calls. Parsed identically to `briefsForIds` in
   * src/lib/roster.ts so a walk-in row and a roster row cannot disagree
   * about the same person.
   */
  /** `Liability.IsReleased`; false means no released waiver on file. */
  waiverSigned: boolean;
  /** `RedAlert` free text; null when none. Information behind the row's
   *  info icon since T20, not a gate. */
  redAlert: string | null;
  /** `YellowAlert` free text; null when none. Same standing as redAlert. */
  yellowAlert: string | null;
  /** `AccountBalance`; null when Mindbody omitted it. */
  balance: number | null;
  /** `MembershipIcon` nonzero. */
  member: boolean;
  /** Staff `Notes`; null when none. */
  notes: string | null;
  /** Mindbody's numeric `UniqueId`, for staff web app links. */
  mindbodyId: number | null;
  /** T307: `Active` is false. Only ever true on a row that asked for
   *  archived people; Mindbody leaves them out otherwise. */
  archived: boolean;
}

export interface SearchResponse {
  results: SearchResult[];
  /** `PaginationResponse.TotalResults` (client.yml:6753), the size of the
   *  whole match set, so a scrolling list knows when to stop asking.
   *  Null when Mindbody omitted it; the caller then stops on a short
   *  page. */
  total: number | null;
}

/**
 * One page of matches. `offset` is `/client/clients`' own page offset
 * (client.yml:1392, "Page offset, defaults to 0"): the attach modal and
 * the walk-in search load the next page as the list scrolls (T42), and
 * every page is one metered call, so nothing here prefetches.
 */
export async function search(
  query: string,
  limit = 12,
  offset = 0,
): Promise<SearchResponse> {
  const q = query.trim();
  if (q.length < 2) return { results: [], total: 0 };

  const body = await mindbody(
    `/client/clients?searchText=${encodeURIComponent(q)}&limit=${limit}` +
      (offset > 0 ? `&offset=${offset}` : ""),
  );
  const totalRaw = body?.PaginationResponse?.TotalResults;
  const total =
    typeof totalRaw === "number" && Number.isFinite(totalRaw) ? totalRaw : null;
  const results: SearchResult[] = [];
  /* Pete's fifth live test: a search once rendered EVERY row as
   * "(unnamed)" and recovered on the next search, with no way to see what
   * came back. The rows are counted here so a repeat leaves a trace in
   * the server log even after the dev drawer's buffer has rolled. */
  let nameless = 0;
  for (const row of body?.Clients ?? []) {
    const parsed = resultOf(row);
    if (parsed === null) continue;
    if (!`${row.FirstName ?? ""} ${row.LastName ?? ""}`.trim()) nameless += 1;
    results.push(parsed);
  }
  if (results.length > 0 && nameless === results.length) {
    /* Keys only, never values: this line goes to a server log. If it ever
     * appears, the shape Mindbody returned is the question, and the dev
     * drawer holds the same call's raw body. */
    const first = (body?.Clients ?? [])[0];
    console.warn(
      `[search] every one of ${results.length} results came back without a ` +
        `name for query length ${q.length}; row keys: ` +
        `${first ? Object.keys(first).join(",") : "none"}`,
    );
  }
  return { results, total };
}

/** The first non-empty phone in the order Mindbody's own client page
 *  reads them, mirroring clientprofile.ts. */
function phoneOf(row: {
  MobilePhone?: unknown;
  HomePhone?: unknown;
  WorkPhone?: unknown;
}): string | null {
  for (const v of [row.MobilePhone, row.HomePhone, row.WorkPhone]) {
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}

/**
 * One Client record as a search result. Shared by the search above and
 * by createClient below (T59b), so a person the counter just signed up
 * renders exactly as they will on their next search.
 */
function resultOf(row: any): SearchResult | null {
  if (row?.Id === null || row?.Id === undefined) return null;
  const name = `${row.FirstName ?? ""} ${row.LastName ?? ""}`.trim();
  return {
    id: String(row.Id),
    /* An email beats "(unnamed)": a nameless row is still a person the
     * teacher may need to pick. */
    name:
      name || (typeof row.Email === "string" ? row.Email : "") || "(unnamed)",
    email: row.Email ?? null,
    phone: phoneOf(row),
    waiverSigned: Boolean(row?.Liability?.IsReleased),
    redAlert:
      typeof row?.RedAlert === "string" && row.RedAlert.trim()
        ? row.RedAlert.trim()
        : null,
    yellowAlert:
      typeof row?.YellowAlert === "string" && row.YellowAlert.trim()
        ? row.YellowAlert.trim()
        : null,
    balance:
      typeof row?.AccountBalance === "number" &&
      Number.isFinite(row.AccountBalance)
        ? row.AccountBalance
        : null,
    member:
      typeof row?.MembershipIcon === "number" && row.MembershipIcon !== 0,
    notes:
      typeof row?.Notes === "string" && row.Notes.trim()
        ? row.Notes.trim()
        : null,
    mindbodyId: typeof row?.UniqueId === "number" ? row.UniqueId : null,
    archived: row?.Active === false,
  };
}

/** T307: the most archived matches one search lists. Past it the answer
 *  says how many more there are and the teacher types more letters. */
const ARCHIVED_SHOWN = 25;
/** Mindbody's largest page. */
const ARCHIVED_PAGE = 200;

/**
 * T307: the ARCHIVED clients a query matches, and only those.
 *
 * `/client/clients` leaves inactive records out unless `includeInactive`
 * is sent (client.yml:1362), and about 50 thousand of site 471's 64
 * thousand are inactive, so a student back after a few years was simply
 * not there. Mindbody has no "inactive only" filter: this asks for
 * everybody and drops the active, which the ordinary search has already
 * listed. A separate call rather than a flag on `search`, because mixed
 * in they would bury the active people a teacher nearly always wants
 * ("fran": 54 active, 206 archived); the browser asks for it once the
 * active list has run out, so the results a teacher is waiting for are
 * never held up by it.
 *
 * `more` counts the matches not listed. Past Mindbody's page of 200 it
 * may include an active person or two, which is close enough for a line
 * that says to type more letters.
 */
export async function searchArchived(
  query: string,
): Promise<{ results: SearchResult[]; more: number }> {
  const q = query.trim();
  if (q.length < 2) return { results: [], more: 0 };
  const body = await mindbody(
    `/client/clients?searchText=${encodeURIComponent(q)}` +
      `&includeInactive=true&limit=${ARCHIVED_PAGE}`,
  );
  const rows: any[] = body?.Clients ?? [];
  const archived = rows
    .map(resultOf)
    .filter((r): r is SearchResult => r !== null && r.archived);
  const total = body?.PaginationResponse?.TotalResults;
  const unread =
    typeof total === "number" && Number.isFinite(total)
      ? Math.max(0, total - rows.length)
      : 0;
  const results = archived.slice(0, ARCHIVED_SHOWN);
  return { results, more: archived.length - results.length + unread };
}

/**
 * T307: make an archived client active again: `Active: true` through
 * T116's audited `updateclient`, and nothing else on the record.
 *
 * The record is read first. An id two records share is refused rather
 * than guessed at (T114: `updateclient` takes the `Id` alone, so the
 * wrong one could be the one woken), and a client who is already active
 * is answered as they are with nothing written, which is also what a
 * second tap or a second iPad gets. Success is Mindbody SAYING the
 * client is active, on the write's own answer or on a read after it.
 */
export async function reactivateClient(
  clientId: string,
  uniqueId: number | null,
  actor?: Actor | null,
): Promise<{
  client: SearchResult;
  suppressed: "dry-run" | "write-guard" | null;
}> {
  const read = async () => {
    const body = await mindbody(
      `/client/clients?clientIds=${encodeURIComponent(clientId)}` +
        `&includeInactive=true&limit=${CLIENT_ID_READ_LIMIT}`,
    );
    const total = body?.PaginationResponse?.TotalResults;
    const pick = pickClientRecord<any>(
      body?.Clients ?? [],
      clientId,
      uniqueId,
      typeof total === "number" ? total : null,
    );
    logClientPick("client-reactivate", clientId, uniqueId, pick);
    if (pick.records > 1) {
      throw new Error(
        `Nothing was changed. ${ambiguousClientMessage(clientId, pick.records)}`,
      );
    }
    const client = pick.row ? resultOf(pick.row) : null;
    if (client === null) {
      throw new Error("Mindbody could not find that client.");
    }
    return client;
  };

  const before = await read();
  if (!before.archived) return { client: before, suppressed: null };
  const res = await updateClientAudited({
    kind: "reactivate",
    clientId,
    fields: { Active: true },
    actor: actor ?? null,
    uniqueId: before.mindbodyId,
    before: {
      ok: true,
      uniqueId: before.mindbodyId,
      values: { Active: false },
    },
  });
  if (res?.DryRun) return { client: before, suppressed: "dry-run" };
  if (res?.WriteSuppressed) return { client: before, suppressed: "write-guard" };
  if (res?.Client?.Active === true) {
    return { client: { ...before, archived: false }, suppressed: null };
  }
  const after = await read();
  if (after.archived) {
    throw new Error(
      "Mindbody took the change but still shows them as archived. " +
        "Reactivate them in Mindbody.",
    );
  }
  return { client: after, suppressed: null };
}

/**
 * T59b: the fields the sign-up form has, in Mindbody's own names, so the
 * required-field read below can say which of the site's requirements the
 * form cannot meet. `Email` and `MobilePhone` are optional on the form
 * but present, so a site requiring them is satisfied when they are
 * filled; the route makes them mandatory when Mindbody lists them.
 */
export const SIGNUP_FORM_FIELDS = [
  "FirstName",
  "LastName",
  "Email",
  "MobilePhone",
] as const;

/* T206: and one more, conditionally. A birth date is not in the list
 * above because the form does not have it: it GROWS it, on a site whose
 * required list names `BirthDate` or `Birthday`, and on any other site
 * the field is absent and the create's body is unchanged. */

/**
 * `GET /client/requiredclientfields` (docs/mindbody-openapi/client.yml:2359):
 * "the list of fields that a new client has to fill out in business
 * mode", the exact list `AddClient` validates against under a staff
 * token. Read once at form open (T59b). The live answer for site 471 is
 * unknown; the call is in the dev drawer whenever the form opens. A read,
 * on the service account like every other read.
 *
 * Returns the raw list and the subset the form has no input for; the
 * form shows those as an amber line and lets the teacher continue,
 * since a refusal from Mindbody is the authoritative answer and comes
 * back in plain words.
 */
export async function requiredClientFields(): Promise<{
  required: string[];
  missing: string[];
}> {
  const body = await mindbody("/client/requiredclientfields");
  const raw: unknown[] = Array.isArray(body?.RequiredClientFields)
    ? body.RequiredClientFields
    : [];
  const required = raw
    .filter((f): f is string => typeof f === "string" && f.trim() !== "")
    .map((f) => f.trim());
  const have = new Set<string>(SIGNUP_FORM_FIELDS);
  /* Mindbody's list may say "Phone" or "MobilePhone" for the one phone
   * field the form has; either is met by it. T206: a birth date is met
   * too, by the fifth field both forms grow when this list asks for one
   * (src/lib/birthdate.ts). Anything else the form cannot answer. */
  const missing = required.filter(
    (f) =>
      !have.has(f) && !/^(mobile)?phone$/i.test(f) && !isBirthDateField(f),
  );
  return { required, missing };
}

/**
 * T204: the same read, cached for the customer display's sign-up scene.
 * The teacher's modal reads it fresh on every open (once per form, a
 * teacher's own tap); the display's idle button is a STUDENT's tap and
 * must not cost a metered call each time somebody prods it, so the
 * answer is held like the catalog's and refreshed every ten minutes. A
 * read that fails is not an error here: the form asks for the four
 * fields it has, and Mindbody's refusal at Create is the authoritative
 * answer and comes back in words.
 */
let requiredFieldsCache: { at: number; value: string[] } | null = null;

/** T204 review: the list belongs to a site, so a T89 target switch drops
 *  it beside the catalog cache. */
export function clearRequiredFieldsCache(): void {
  requiredFieldsCache = null;
}
const REQUIRED_FIELDS_TTL_MS = 10 * 60 * 1000;

export async function cachedRequiredClientFields(
  now = Date.now(),
): Promise<string[]> {
  if (
    requiredFieldsCache !== null &&
    now - requiredFieldsCache.at < REQUIRED_FIELDS_TTL_MS
  ) {
    return requiredFieldsCache.value;
  }
  try {
    const { required } = await requiredClientFields();
    requiredFieldsCache = { at: now, value: required };
    return required;
  } catch {
    return requiredFieldsCache?.value ?? [];
  }
}

export interface NewClientInput {
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  sendAccountEmails: boolean;
  sendPromotionalEmails: boolean;
  /** T204: the self-serve sign-up asks the two consent questions as
   *  channels, not as three flags each, and sends all six on the
   *  CREATE. The schedule email flag and the three text flags are
   *  omitted entirely when undefined, so T59b's counter form is one
   *  unchanged payload. `AddClientRequest` lists the text flags without
   *  `updateclient`'s "cannot be updated by developers" caveat
   *  (client.yml:4945-4956 against :5290-5309), which is the whole
   *  reason they ride the create; whether Mindbody keeps them is probe
   *  D-B3 and is read back by /api/client-create. */
  sendScheduleEmails?: boolean;
  sendAccountTexts?: boolean;
  sendPromotionalTexts?: boolean;
  sendScheduleTexts?: boolean;
  /** T206: `YYYY-MM-DD`, and only on a site that asks for one. Absent
   *  (or null) sends no `BirthDate` at all, which is what every site
   *  that does not ask gets, exactly as before. */
  birthDate?: string | null;
}

/** T204: the three text flags, in Mindbody's own names. */
export const CONSENT_TEXT_FLAGS = [
  "SendAccountTexts",
  "SendPromotionalTexts",
  "SendScheduleTexts",
] as const;

/**
 * T59b: create a client at the counter. `POST /client/addclient`
 * (docs/mindbody-openapi/client.yml:2491, `AddClientRequest` ~4709).
 * Under the signed-in teacher's token it "respects Business Mode
 * required fields", which is why the form reads requiredClientFields
 * first; and since May 2020 Mindbody refuses a duplicate, defined as
 * the same first name, last name and email.
 *
 * The payload is exactly the four fields Pete named ("first name, last
 * name, email, phone. Nothing else") plus the two T53 consent flags the
 * form asks in the same breath; both flags are sent explicitly, ticked
 * or not, so an unticked box is a recorded no rather than Mindbody's
 * default. Nothing else: not Active, not LiabilityRelease (the waiver
 * dialog is the ONLY thing that sets that, T18), no address. Property
 * names are the schema's own: FirstName, LastName, Email, MobilePhone,
 * SendAccountEmails, SendPromotionalEmails. T206 adds `BirthDate`, and
 * only when the caller has one: a site whose required list asks for a
 * birth date (site -99 does; site 471's list has never been read live,
 * T59b) refuses the create without it, and every other site sends the
 * same body it always did.
 *
 * The write guard: there is no client id yet, and `mindbody()` finds
 * none in the body either (it reads ClientId/ClientIds/UniqueClientId,
 * and AddClientRequest has none), so under POS_WRITE_CLIENT_IDS the call
 * is suppressed as "(none named)". That is the right answer: a dummy
 * cannot be pre-listed for its own creation, so a guarded run can never
 * create a client. Suppression is reported, never dressed as success.
 */
export async function createClient(
  input: NewClientInput,
  actor?: Actor | null,
): Promise<{
  suppressed: "dry-run" | "write-guard" | null;
  /** The new client as a search result; null when suppressed. */
  client: SearchResult | null;
}> {
  const res = await mindbody("/client/addclient", {
    method: "POST",
    body: {
      FirstName: input.firstName,
      LastName: input.lastName,
      ...(input.email ? { Email: input.email } : {}),
      ...(input.phone ? { MobilePhone: input.phone } : {}),
      SendAccountEmails: input.sendAccountEmails,
      SendPromotionalEmails: input.sendPromotionalEmails,
      ...(input.sendScheduleEmails === undefined
        ? {}
        : { SendScheduleEmails: input.sendScheduleEmails }),
      ...(input.sendAccountTexts === undefined
        ? {}
        : { SendAccountTexts: input.sendAccountTexts }),
      ...(input.sendPromotionalTexts === undefined
        ? {}
        : { SendPromotionalTexts: input.sendPromotionalTexts }),
      ...(input.sendScheduleTexts === undefined
        ? {}
        : { SendScheduleTexts: input.sendScheduleTexts }),
      /* T206: the one field a site can demand that the four Pete named
       * do not cover. Naive and site-local like every Mindbody
       * datetime. */
      ...(input.birthDate
        ? { BirthDate: birthDateForMindbody(input.birthDate) }
        : {}),
    },
    /* Deliberately absent: a create has no client id to name. See above. */
    clientId: undefined,
    ...(actor ? { actor } : {}),
  });
  if (res?.DryRun) return { suppressed: "dry-run", client: null };
  if (res?.WriteSuppressed) return { suppressed: "write-guard", client: null };
  const client = resultOf(res?.Client);
  if (client === null) {
    throw new Error(
      "Mindbody answered the sign-up without a client id; search for " +
        "the name before trying again.",
    );
  }
  return { suppressed: null, client };
}

/**
 * T204 / probe D-B3: did the three text flags STICK?
 *
 * `updateclient` documents them as "cannot be updated by developers,
 * ignored" (client.yml:5290-5309) and `AddClientRequest` lists them
 * without that caveat, so the sign-up sends them on the create and this
 * reads the client back to see what Mindbody kept. True when all three
 * came back set, false when any did not, and NULL when the read failed
 * or the answer carried none of the fields at all, which is "no
 * evidence" rather than "dropped": a Notes line saying a teacher must
 * set it by hand is worth filing on evidence, not on a failed read.
 *
 * A read on the service account like every other read, and it never
 * throws: the client already exists by the time this runs.
 */
export async function readTextOptInStuck(
  clientId: string,
): Promise<boolean | null> {
  try {
    const body = await mindbody(
      `/client/clients?clientIds=${encodeURIComponent(clientId)}&limit=1`,
    );
    const row = (body?.Clients ?? []).find(
      (c: { Id?: unknown }) => String(c?.Id ?? "") === clientId,
    );
    if (!row) return null;
    const seen = CONSENT_TEXT_FLAGS.filter(
      (f) => typeof row[f] === "boolean",
    );
    if (seen.length === 0) return null;
    return CONSENT_TEXT_FLAGS.every((f) => row[f] === true);
  } catch {
    return null;
  }
}

/**
 * Whether a refused addclient was Mindbody's duplicate rule. The spec
 * documents the rule but not the wording; the call log holds the exact
 * message the first time it happens live, and this widens if needed.
 */
export function isDuplicateClientError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /duplicate|already exist|already has|already in use/i.test(message);
}

/**
 * T208: the person Mindbody refused the create FOR.
 *
 * Pete's second drive: "if we think they already exist, the teacher
 * should have a UI that very obviously states that instead of going to
 * 'New client'." The screen can only say who it thinks they are if the
 * server looks, so a duplicate refusal costs ONE search -- the same
 * `searchText` call /api/search makes, on the typed email, or on
 * "first last" when there is no email, because Mindbody's duplicate
 * rule keys on first name, last name and email together.
 *
 * The match is the row whose name AND email both match, case
 * insensitively; failing that, a search that found exactly one person
 * is that person; failing that, null, and the screen says Mindbody
 * refused it without naming anybody. Never throws: a failed lookup is
 * a duplicate with no match, which is the answer the counter had
 * before this existed.
 */
export async function findExistingClient(input: {
  firstName: string;
  lastName: string;
  email: string | null;
}): Promise<SearchResult | null> {
  const whole = `${input.firstName} ${input.lastName}`.trim();
  const query = (input.email ?? "").trim() || whole;
  if (query.length < 2) return null;
  try {
    /* T307: archived people INCLUDED. Mindbody's duplicate rule counts
     * them and its search leaves them out, so a student back after four
     * years was refused as a duplicate of nobody, ten times over, with
     * no way forward on the screen (Frances Hansot, 2026-12-23). An
     * active account still wins over an archived one. */
    const body = await mindbody(
      `/client/clients?searchText=${encodeURIComponent(query)}` +
        `&includeInactive=true&limit=50`,
    );
    const all = ((body?.Clients ?? []) as unknown[])
      .map(resultOf)
      .filter((r): r is SearchResult => r !== null);
    const active = all.filter((r) => !r.archived);
    const archived = all.filter((r) => r.archived);
    const flat = (v: string | null) =>
      (v ?? "").trim().replace(/\s+/g, " ").toLowerCase();
    const same = (a: string | null, b: string | null) => flat(a) === flat(b);
    const exact = (r: SearchResult) =>
      same(r.name, whole) &&
      (input.email === null ? true : same(r.email, input.email));
    const hit = active.find(exact) ?? archived.find(exact);
    if (hit) return hit;
    /* A lone row is only evidence when it is the ONLY row, archived ones
     * counted: a family sharing an email has one active member who is not
     * the archived one standing here. */
    const total = body?.PaginationResponse?.TotalResults;
    const alone =
      all.length === 1 && !(typeof total === "number" && total > 1);
    return alone ? (all[0] ?? null) : null;
  } catch {
    return null;
  }
}

/** The match as the decision modal shows it: what a teacher already
 *  reads off a profile, and no more. The name is split the way the
 *  search joined it, which is what the form's two fields want. */
export function matchFields(row: SearchResult): {
  id: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  archived: boolean;
  redAlert: string | null;
  yellowAlert: string | null;
} {
  const parts = row.name.trim().split(/\s+/);
  const firstName = parts.length > 1 ? (parts[0] ?? "") : row.name.trim();
  const lastName = parts.length > 1 ? parts.slice(1).join(" ") : "";
  return {
    id: row.id,
    firstName,
    lastName,
    email: row.email,
    phone: row.phone,
    archived: row.archived,
    /* T307: the one tap reactivates, books and checks in, so the alert
     * has to be on the screen that offers it. */
    redAlert: row.redAlert,
    yellowAlert: row.yellowAlert,
  };
}
