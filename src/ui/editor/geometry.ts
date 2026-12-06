/**
 * Pure geometry for the manual editor: collision, snapping and finding a free
 * spot. All values are integer lengths in 0.1 mm. No React, no DOM.
 *
 * A "group" is one or more pieces moved together. Members are given relative
 * to the group origin (the top-left of their bounding box); a position is the
 * origin's sheet coordinate.
 */
import type { Len, Rect } from '../../types'

export interface Member {
  /** Offset from the group origin. */
  ox: Len
  oy: Len
  w: Len
  h: Len
}

export interface Point {
  x: Len
  y: Len
}

/** True if two pieces are at least `kerf` apart on some axis. */
export function separated(a: Rect, b: Rect, kerf: Len): boolean {
  return (
    a.x + a.w + kerf <= b.x || b.x + b.w + kerf <= a.x || a.y + a.h + kerf <= b.y || b.y + b.h + kerf <= a.y
  )
}

export function inside(r: Rect, area: Rect): boolean {
  return r.x >= area.x && r.y >= area.y && r.x + r.w <= area.x + area.w && r.y + r.h <= area.y + area.h
}

export function rectValid(r: Rect, obstacles: readonly Rect[], area: Rect, kerf: Len): boolean {
  if (!inside(r, area)) return false
  for (const o of obstacles) if (!separated(r, o, kerf)) return false
  return true
}

export function groupRects(members: readonly Member[], at: Point): Rect[] {
  return members.map((m) => ({ x: at.x + m.ox, y: at.y + m.oy, w: m.w, h: m.h }))
}

/** Every member inside the area and at least a kerf from every obstacle. */
export function groupValid(
  members: readonly Member[],
  at: Point,
  obstacles: readonly Rect[],
  area: Rect,
  kerf: Len,
): boolean {
  return groupRects(members, at).every((r) => rectValid(r, obstacles, area, kerf))
}

export function boundingBox(rects: readonly Rect[]): Rect {
  let x1 = Infinity
  let y1 = Infinity
  let x2 = -Infinity
  let y2 = -Infinity
  for (const r of rects) {
    x1 = Math.min(x1, r.x)
    y1 = Math.min(y1, r.y)
    x2 = Math.max(x2, r.x + r.w)
    y2 = Math.max(y2, r.y + r.h)
  }
  return rects.length ? { x: x1, y: y1, w: x2 - x1, h: y2 - y1 } : { x: 0, y: 0, w: 0, h: 0 }
}

/** Members of a group made of these rects, and the group origin. */
export function toGroup(rects: readonly Rect[]): { members: Member[]; origin: Point } {
  const b = boundingBox(rects)
  return {
    members: rects.map((r) => ({ ox: r.x - b.x, oy: r.y - b.y, w: r.w, h: r.h })),
    origin: { x: b.x, y: b.y },
  }
}

type Axis = 'x' | 'y'
const pos = (r: Rect, a: Axis) => (a === 'x' ? r.x : r.y)
const len = (r: Rect, a: Axis) => (a === 'x' ? r.w : r.h)
const mOff = (m: Member, a: Axis) => (a === 'x' ? m.ox : m.oy)
const mLen = (m: Member, a: Axis) => (a === 'x' ? m.w : m.h)

/**
 * Snap targets for the group origin on one axis: the usable area's edges, a
 * kerf away from each obstacle's sides (the "neighbour" snaps), and flush
 * with each obstacle's sides (alignment).
 */
export function axisCandidates(
  axis: Axis,
  members: readonly Member[],
  obstacles: readonly Rect[],
  area: Rect,
  kerf: Len,
  /**
   * Group origin on the other axis plus a reach. When given, neighbour
   * targets only come from obstacles that face a member across this axis
   * (their spans on the other axis overlap within `reach`).
   */
  facing?: { at: Len; reach: Len },
): { value: Len; kind: 'edge' | 'neighbour' | 'align' }[] {
  const out: { value: Len; kind: 'edge' | 'neighbour' | 'align' }[] = []
  const other: Axis = axis === 'x' ? 'y' : 'x'
  const lo = pos(area, axis)
  const hi = lo + len(area, axis)
  for (const m of members) {
    const mo = mOff(m, axis)
    const ml = mLen(m, axis)
    out.push({ value: lo - mo, kind: 'edge' }, { value: hi - ml - mo, kind: 'edge' })
    for (const o of obstacles) {
      const os = pos(o, axis)
      const oe = os + len(o, axis)
      let faces = true
      if (facing) {
        const ms = facing.at + mOff(m, other)
        const me = ms + mLen(m, other)
        const qs = pos(o, other)
        const qe = qs + len(o, other)
        faces = ms < qe + facing.reach && qs < me + facing.reach
      }
      if (faces)
        out.push(
          { value: oe + kerf - mo, kind: 'neighbour' },
          { value: os - kerf - ml - mo, kind: 'neighbour' },
        )
      out.push({ value: os - mo, kind: 'align' }, { value: oe - ml - mo, kind: 'align' })
    }
  }
  return out
}

const RANK = { edge: 0, neighbour: 1, align: 2 } as const

function snapAxis(
  axis: Axis,
  desired: Len,
  otherDesired: Len,
  members: readonly Member[],
  obstacles: readonly Rect[],
  area: Rect,
  kerf: Len,
  threshold: Len,
): Len {
  let best = desired
  let bestD = Infinity
  let bestRank = 3
  for (const c of axisCandidates(axis, members, obstacles, area, kerf, {
    at: otherDesired,
    reach: kerf + threshold,
  })) {
    const d = Math.abs(c.value - desired)
    if (d > threshold) continue
    if (d < bestD || (d === bestD && RANK[c.kind] < bestRank)) {
      best = c.value
      bestD = d
      bestRank = RANK[c.kind]
    }
  }
  return best
}

/**
 * Remove sub-kerf gaps between the group and the usable area's edges: a gap
 * of 0 < g ≤ kerf can't be trimmed off by a saw cut, so the group is pushed
 * flush against that edge. (No piece can sit in such a gap, so this never
 * creates a collision.)
 */
export function fixEdgeGaps(members: readonly Member[], at: Point, area: Rect, kerf: Len): Point {
  const b = boundingBox(groupRects(members, at))
  let { x, y } = at
  const gl = b.x - area.x
  const gr = area.x + area.w - (b.x + b.w)
  const gt = b.y - area.y
  const gb = area.y + area.h - (b.y + b.h)
  if (gl > 0 && gl <= kerf) x -= gl
  else if (gr > 0 && gr <= kerf) x += gr
  if (gt > 0 && gt <= kerf) y -= gt
  else if (gb > 0 && gb <= kerf) y += gb
  return { x, y }
}

/**
 * Snap a group position to the nearest edge / neighbour / alignment target on
 * each axis within `threshold` (never less than the kerf, so sub-kerf gaps
 * always close), then remove sub-kerf gaps at the area's edges.
 */
export function snapGroup(
  members: readonly Member[],
  desired: Point,
  obstacles: readonly Rect[],
  area: Rect,
  kerf: Len,
  threshold: Len,
): Point {
  const t = Math.max(threshold, kerf)
  const d = { x: Math.round(desired.x), y: Math.round(desired.y) }
  const snapped = {
    x: snapAxis('x', d.x, d.y, members, obstacles, area, kerf, t),
    y: snapAxis('y', d.y, d.x, members, obstacles, area, kerf, t),
  }
  return fixEdgeGaps(members, snapped, area, kerf)
}

/** How many candidate values per axis the nearest-spot search looks at. */
const SEARCH_PER_AXIS = 80

/**
 * Nearest valid position within `maxDist` of `desired` (Euclidean), searched
 * over the snap targets on each axis plus the desired value itself. Null when
 * none is found.
 */
export function nearestValid(
  members: readonly Member[],
  desired: Point,
  obstacles: readonly Rect[],
  area: Rect,
  kerf: Len,
  maxDist: Len,
): Point | null {
  const d = { x: Math.round(desired.x), y: Math.round(desired.y) }
  const values = (axis: Axis) => {
    const want = axis === 'x' ? d.x : d.y
    const set = new Set<Len>([want])
    for (const c of axisCandidates(axis, members, obstacles, area, kerf))
      if (Math.abs(c.value - want) <= maxDist) set.add(c.value)
    return [...set].sort((a, b) => Math.abs(a - want) - Math.abs(b - want)).slice(0, SEARCH_PER_AXIS)
  }
  const xs = values('x')
  const ys = values('y')
  const pairs: { x: Len; y: Len; dist: number }[] = []
  for (const x of xs)
    for (const y of ys) {
      const dist = Math.hypot(x - d.x, y - d.y)
      if (dist <= maxDist) pairs.push({ x, y, dist })
    }
  pairs.sort((a, b) => a.dist - b.dist || a.y - b.y || a.x - b.x)
  for (const p of pairs) {
    const at = fixEdgeGaps(members, p, area, kerf)
    if (groupValid(members, at, obstacles, area, kerf)) return at
  }
  return null
}

export type DropResolution = { at: Point; adjusted: boolean } | null

/**
 * Where a dropped group ends up: the snapped spot if it is valid, otherwise
 * the nearest valid spot within `searchDist`, otherwise null (the caller
 * reverts the drag). `adjusted` tells whether it was moved off the snapped spot.
 */
export function resolveDrop(
  members: readonly Member[],
  desired: Point,
  obstacles: readonly Rect[],
  area: Rect,
  kerf: Len,
  snapDist: Len,
  searchDist: Len,
): DropResolution {
  const snapped = snapGroup(members, desired, obstacles, area, kerf, snapDist)
  if (groupValid(members, snapped, obstacles, area, kerf)) return { at: snapped, adjusted: false }
  const near = nearestValid(members, desired, obstacles, area, kerf, searchDist)
  return near ? { at: near, adjusted: true } : null
}

/**
 * First free spot for a w × h piece, scanning top to bottom, left to right
 * over positions flush with the area's edge or a kerf past a piece.
 */
export function findFreeSpot(
  w: Len,
  h: Len,
  obstacles: readonly Rect[],
  area: Rect,
  kerf: Len,
): Point | null {
  if (w > area.w || h > area.h) return null
  const xs = new Set<Len>([area.x])
  const ys = new Set<Len>([area.y])
  for (const o of obstacles) {
    xs.add(o.x + o.w + kerf)
    ys.add(o.y + o.h + kerf)
  }
  const sx = [...xs].filter((x) => x + w <= area.x + area.w).sort((a, b) => a - b)
  const sy = [...ys].filter((y) => y + h <= area.y + area.h).sort((a, b) => a - b)
  const m: Member[] = [{ ox: 0, oy: 0, w, h }]
  for (const y of sy)
    for (const x of sx) {
      const at = fixEdgeGaps(m, { x, y }, area, kerf)
      if (groupValid(m, at, obstacles, area, kerf)) return at
    }
  return null
}
