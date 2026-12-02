"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

/**
 * T307 (Pete: "right now there is just a promo code field. instead, make
 * a promo button. that opens a modal. they can either select from a
 * preset list or enter a code."). One piece for the Cart screen and the
 * roster's "Pay and check in", which both had T220's field.
 *
 * The button opens a modal: the studio's presets (a name, a line, the
 * code), each a 64px tap, and under them T220's field for any other
 * code. Either way the result is ONE call to `onApply(code)`, exactly
 * what the old field's Apply did, so Mindbody judges it on the ticket's
 * own pricing and nothing about T220 or T298 changes. A code is not an
 * amount (T35's recorded exception), so the field raises the keyboard.
 *
 * When a code cannot go on this ticket (`blocked`), the button still
 * opens and says why in the modal, with every choice off.
 */

export interface PromoPresetView {
  name: string;
  note: string;
  code: string;
}

export function PromoPicker({
  presets,
  disabled,
  blocked,
  onApply,
}: {
  presets: readonly PromoPresetView[];
  disabled: boolean;
  blocked: string | null;
  onApply: (code: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const apply = (code: string) => {
    const c = code.trim();
    if (c === "" || blocked !== null) return;
    setOpen(false);
    setDraft("");
    onApply(c);
  };

  return (
    <>
      <button
        type="button"
        className="promo-open"
        disabled={disabled}
        onClick={() => {
          setDraft("");
          setOpen(true);
        }}
      >
        Promo
      </button>
      {open && typeof document !== "undefined"
        ? createPortal(
            <div
              className="modal-scrim promo-scrim"
              role="presentation"
              onClick={() => setOpen(false)}
            >
              <div
                className="modal modal-sale promo-modal"
                role="dialog"
                aria-modal="true"
                aria-label="Promotion"
                onClick={(e) => e.stopPropagation()}
              >
                <p className="modal-title">Promotion</p>
                <div className="promo-modal-body">
                  {blocked !== null ? (
                    <p className="promo-note muted-note" role="status">
                      {blocked}
                    </p>
                  ) : null}
                  {presets.length > 0 ? (
                    <div className="promo-presets" role="group" aria-label="Presets">
                      {presets.map((p) => (
                        <button
                          key={`${p.code}|${p.name}`}
                          type="button"
                          className="promo-preset"
                          disabled={blocked !== null}
                          onClick={() => apply(p.code)}
                        >
                          <span className="promo-preset-name">{p.name}</span>
                          {p.note ? (
                            <span className="promo-preset-note">{p.note}</span>
                          ) : null}
                          <span className="promo-preset-code">Code {p.code}</span>
                        </button>
                      ))}
                    </div>
                  ) : null}
                  <p className="pad-kicker promo-or">
                    {presets.length > 0 ? "Or enter a code" : "Enter a code"}
                  </p>
                  <div className="promo-entry">
                    <input
                      className="promo-input"
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") apply(draft);
                      }}
                      autoComplete="off"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      enterKeyHint="done"
                      maxLength={50}
                      disabled={blocked !== null}
                      aria-label="Promotion code"
                      placeholder="Promo code"
                    />
                    <button
                      type="button"
                      className="promo-btn"
                      disabled={blocked !== null || draft.trim() === ""}
                      onClick={() => apply(draft)}
                    >
                      Apply
                    </button>
                  </div>
                  <p className="promo-note muted-note">
                    Mindbody decides what a code takes off and what it applies to.
                  </p>
                </div>
                <div className="modal-actions">
                  <button
                    type="button"
                    className="modal-cancel"
                    onClick={() => setOpen(false)}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
