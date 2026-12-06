/**
 * Undo/redo history. Pure and generic: entries are stored by reference, so
 * callers must treat them as immutable. Undo returns the exact earlier value.
 */
export interface History<T> {
  past: T[]
  present: T
  future: T[]
}

/** Oldest entries are dropped beyond this many undo steps. */
export const HISTORY_LIMIT = 200

export function initHistory<T>(present: T): History<T> {
  return { past: [], present, future: [] }
}

/** Record a new present. Clears the redo stack. */
export function pushHistory<T>(h: History<T>, next: T, limit = HISTORY_LIMIT): History<T> {
  const past = [...h.past, h.present]
  if (past.length > limit) past.splice(0, past.length - limit)
  return { past, present: next, future: [] }
}

export function undo<T>(h: History<T>): History<T> {
  if (h.past.length === 0) return h
  return {
    past: h.past.slice(0, -1),
    present: h.past[h.past.length - 1],
    future: [h.present, ...h.future],
  }
}

export function redo<T>(h: History<T>): History<T> {
  if (h.future.length === 0) return h
  return { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1) }
}

/** Replace the present without recording a step (e.g. settings changed under it). */
export function replacePresent<T>(h: History<T>, present: T): History<T> {
  return { ...h, present }
}

export const canUndo = <T>(h: History<T>) => h.past.length > 0
export const canRedo = <T>(h: History<T>) => h.future.length > 0
