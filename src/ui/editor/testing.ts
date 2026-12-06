/** Test helpers: fixture layouts for the editor tests. */
import { withRebuiltTree } from '../../cutTree'
import type { Layout, Piece, Placement, Settings, SheetStock } from '../../types'
import { DEFAULT_SETTINGS } from '../../types'

/** Pinwheel job: a 1000 × 1000 mm sheet, kerf 3 mm, four pieces that interlock around a hole. */
export const pinwheel = (() => {
  const settings: Settings = { ...DEFAULT_SETTINGS, kerf: 30, edgeTrim: 0, partialCuts: 'off' }
  const pieces: Piece[] = [
    { id: 'a', w: 6000, h: 4000, quantity: 1 },
    { id: 'b', w: 3700, h: 6000, quantity: 1 },
    { id: 'c', w: 6000, h: 3700, quantity: 1 },
    { id: 'd', w: 3700, h: 5700, quantity: 1, canRotate: false },
  ]
  const stock: SheetStock[] = [{ id: 's1', w: 10000, h: 10000, quantity: 2 }]
  const place = (uid: string, x: number, y: number, w: number, h: number): Placement => ({
    uid,
    pieceId: uid.split('#')[0],
    x,
    y,
    w,
    h,
    rotated: false,
  })
  /** A, B, C placed (guillotine-cuttable); D in the tray. Placing D at (0, 4300) closes the pinwheel. */
  const layout: Layout = {
    sheets: [
      withRebuiltTree(
        {
          id: 'sheet-1',
          stockId: 's1',
          w: 10000,
          h: 10000,
          placements: [
            place('a#0', 0, 0, 6000, 4000),
            place('b#0', 6300, 0, 3700, 6000),
            place('c#0', 4000, 6300, 6000, 3700),
          ],
          cutTree: null,
        },
        settings,
      ),
    ],
    unplaced: [{ uid: 'd#0', pieceId: 'd' }],
    algorithm: 'guillotine',
    sort: 'input',
    rotation: true,
    blockGrouping: false,
  }
  return { settings, pieces, stock, layout, closeAt: { x: 0, y: 4300 } }
})()
