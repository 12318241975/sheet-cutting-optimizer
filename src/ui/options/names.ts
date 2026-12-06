/** Display names of algorithms and sort methods. */
import type { AlgorithmId, SortMethod } from '../../types'

export const ALGORITHM_NAMES: Record<AlgorithmId, string> = {
  strip: 'Strip',
  guillotine: 'Guillotine best-fit',
  maxrects: 'MaxRects',
  skyline: 'Skyline',
}

export const SORT_NAMES: Record<SortMethod, string> = {
  area: 'area',
  'longest-side': 'longest side',
  perimeter: 'perimeter',
  'width-height': 'width, then height',
  'height-width': 'height, then width',
  quantity: 'quantity',
  input: 'input order',
}
