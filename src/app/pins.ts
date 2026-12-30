"use client";

import { useSyncExternalStore } from "react";

/**
 * T313: whether approvals ask for a teacher's PIN, as the server last
 * said. It decides what the approval boxes DRAW; /api/teacher/verify
 * decides what is allowed, and when the two disagree its answer
 * (`pinRequired: true`) corrects this copy and the pad appears.
 */
let required = false;
const subs = new Set<() => void>();

/** Record what a server answer said; anything but a boolean is ignored. */
export function notePinsRequired(v: unknown): void {
  if (typeof v !== "boolean" || v === required) return;
  required = v;
  for (const sub of subs) sub();
}

export function pinsRequired(): boolean {
  return required;
}

function subscribe(sub: () => void): () => void {
  subs.add(sub);
  return () => {
    subs.delete(sub);
  };
}

export function usePinsRequired(): boolean {
  return useSyncExternalStore(subscribe, pinsRequired, () => false);
}
