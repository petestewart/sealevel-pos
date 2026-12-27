"use client";

import { Hit } from "./Hit";

/**
 * T307: the archived accounts a search matched, under the active ones.
 *
 * Mindbody's search leaves archived (inactive) people out unless it is
 * asked, and most of this studio's records are archived, so a student
 * back after a few years read as "Nobody found" and a sign-up Mindbody
 * refused as a duplicate had nobody to match (Pete's teacher, 2026-12-23:
 * Evan Sadler and Frances Hansot). These rows never book, attach or pick
 * anybody: the one control makes the account active again, and the
 * person then moves up into the ordinary results with every gate those
 * rows already have.
 *
 * List items only, so the walk-in list, the attach list and the guest
 * picker can each put them inside the list they already draw.
 */
export interface ArchivedPerson {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  redAlert: string | null;
  yellowAlert: string | null;
  mindbodyId: number | null;
}

/** What the archived half of a search is doing. `more` is how many
 *  matched beyond the ones listed. */
export interface ArchivedState<P extends ArchivedPerson = ArchivedPerson> {
  loading: boolean;
  failed: boolean;
  people: P[];
  more: number;
}

export const NO_ARCHIVED: ArchivedState<never> = {
  loading: false,
  failed: false,
  people: [],
  more: 0,
};

/** Bring a just-reactivated person's ordinary row into view, once it has
 *  been drawn; it may be above the fold of a long list. */
export function showClientRow(id: string): void {
  setTimeout(() => {
    document
      .querySelector(`.modal [data-client="${CSS.escape(id)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, 50);
}

export default function ArchivedRows<P extends ArchivedPerson>(props: {
  state: ArchivedState<P>;
  /** The query these rows answer, for the bold match. */
  q: string;
  /** The client being reactivated, one at a time. */
  busyId: string | null;
  /** What the last tap on a row came back with, by client id. */
  messages: Record<string, string>;
  /** Alert text as the caller shows it (page.tsx strips signatures). */
  alertText?: (text: string) => string;
  onReactivate: (person: P) => void;
}) {
  const { state, q, busyId, messages, onReactivate } = props;
  const alertText = props.alertText ?? ((t: string) => t);
  if (state.loading) {
    return (
      <li className="archived-line">
        <span className="spinner" aria-label="working" /> Checking archived
        accounts...
      </li>
    );
  }
  if (state.failed) {
    return (
      <li className="archived-line">
        Archived accounts could not be checked. Search again to retry.
      </li>
    );
  }
  if (state.people.length === 0 && state.more === 0) return null;
  return (
    <>
      <li className="archived-head">Archived accounts</li>
      {state.people.map((p) => {
        const contact = [p.email, p.phone].filter(Boolean).join(" · ");
        const working = busyId === p.id;
        const msg = messages[p.id];
        return (
          <li key={`archived-${p.id}-${p.mindbodyId ?? ""}`}>
            <div className="archived-row">
              <div className="archived-who">
                <span className="name-text">
                  <Hit text={p.name} q={q} />
                </span>
                {contact ? (
                  <span className="contact-line">
                    <Hit text={contact} q={q} />
                  </span>
                ) : null}
                {p.redAlert ? (
                  <span className="subline stop-text">
                    Alert: {alertText(p.redAlert)}
                  </span>
                ) : p.yellowAlert ? (
                  <span className="subline">
                    Note: {alertText(p.yellowAlert)}
                  </span>
                ) : null}
                {msg ? (
                  <span className="subline" role="alert">
                    {msg}
                  </span>
                ) : null}
              </div>
              <button
                type="button"
                className="archived-go"
                disabled={busyId !== null}
                aria-label={`Reactivate ${p.name}`}
                onClick={() => onReactivate(p)}
              >
                {working ? (
                  <span className="spinner" aria-label="working" />
                ) : (
                  "Reactivate"
                )}
              </button>
            </div>
          </li>
        );
      })}
      {state.more > 0 ? (
        <li className="archived-line">
          There are more archived matches. Type more of the name to narrow it
          down.
        </li>
      ) : null}
    </>
  );
}
