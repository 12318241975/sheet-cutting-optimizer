/**
 * Benchmark runner: every packer × sort on the brief's benchmark and the 20
 * random jobs. Prints a table and writes bench/results/packers.md.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { layoutStats } from '../src/solver/stats'
import { guillotinePacker } from '../src/solver/guillotine'
import { maxRectsPacker } from '../src/solver/maxrects'
import { skylinePacker } from '../src/solver/skyline'
import { stripPacker } from '../src/solver/strip'
import type { Packer, SortMethod } from '../src/types'
import { allJobs } from '../tests/fixtures/jobs'
import { validateLayout } from '../tests/validator'

const SORTS: SortMethod[] = [
  'area',
  'longest-side',
  'perimeter',
  'width-height',
  'height-width',
  'quantity',
  'input',
]
const PACKERS: Packer[] = [stripPacker, guillotinePacker, maxRectsPacker, skylinePacker]

it('benchmark table', () => {
  const rows: string[] = [
    '| Job | Packer | Best sort | Utilization | Sheets | Cuts | Unplaced | ms (7 sorts) | Valid |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ]
  let invalid = 0
  for (const job of allJobs) {
    for (const packer of PACKERS) {
      const partial = packer.id === 'maxrects' || packer.id === 'skyline'
      const settings = { ...job.settings, partialCuts: partial ? ('any' as const) : ('off' as const) }
      let best: { sort: SortMethod; u: number; sheets: number; cuts: number; unplaced: number } | null = null
      let valid = true
      const t0 = performance.now()
      for (const sort of SORTS) {
        const s = { ...settings, sort }
        const layout = packer.pack(job.pieces, job.stock, s)
        if (validateLayout(layout, job.pieces, job.stock, s).length > 0) valid = false
        const st = layoutStats(layout, s)
        const better =
          !best ||
          st.unplacedCount < best.unplaced ||
          (st.unplacedCount === best.unplaced && st.utilization > best.u + 1e-9) ||
          (st.unplacedCount === best.unplaced &&
            Math.abs(st.utilization - best.u) < 1e-9 &&
            st.cutCount < best.cuts)
        if (better)
          best = {
            sort,
            u: st.utilization,
            sheets: st.sheetsUsed,
            cuts: st.cutCount,
            unplaced: st.unplacedCount,
          }
      }
      const ms = performance.now() - t0
      if (!valid) invalid++
      rows.push(
        `| ${job.name} | ${packer.id} | ${best!.sort} | ${(best!.u * 100).toFixed(1)}% | ${best!.sheets} | ${best!.cuts} | ${best!.unplaced} | ${ms.toFixed(0)} | ${valid ? 'yes' : 'NO'} |`,
      )
    }
  }
  const table = rows.join('\n')
  mkdirSync('bench/results', { recursive: true })
  writeFileSync('bench/results/packers.md', `# Packer benchmark\n\n${table}\n`)
  console.log(table)
  expect(invalid).toBe(0)
})
