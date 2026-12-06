/**
 * Cut tree module: cut list, guillotine checker, leftovers and sheet stats.
 * Pure: no UI imports.
 */
export { buildCutList, countCuts, cutListRows, type CutRow } from './cutList'
export { buildCutTree, isGuillotine, usableRect, withRebuiltTree } from './checker'
export {
  isScrap,
  largestFreeRect,
  leftovers,
  maximalFreeRects,
  sheetStats,
  usableOffcuts,
  type Offcut,
  type SheetStats,
} from './leftovers'
export {
  deriveSegments,
  fitsPartialLevel,
  segmentLength,
  sheetSegments,
  type SegmentSettings,
  type SheetSegments,
} from './segments'
