import { UNITS_PER_MM, type Len } from './types'

/** Millimetres → internal units (0.1 mm), rounded to the nearest unit. */
export function mmToLen(mm: number): Len {
  return Math.round(mm * UNITS_PER_MM)
}

/** Internal units → millimetres. */
export function lenToMm(len: Len): number {
  return len / UNITS_PER_MM
}

/** Format a length for display: "600" or "600.5" (mm, no unit). */
export function formatMm(len: Len): string {
  const mm = lenToMm(len)
  return Number.isInteger(mm) ? String(mm) : mm.toFixed(1)
}
