/**
 * All export pages of a layout (one or more pages per sheet; the job summary
 * page only on request), as
 * SVG strings with their paper size. Shared by the PDF and PNG exporters.
 */
import type { Layout, Piece, Settings, SheetStock } from '../types'
import { choosePageMm, cuttingSheetPages } from './cuttingSheetSvg'
import { summarySvg } from './summarySvg'
import { paperMm, today, type PaperSize } from './svg'

export interface ExportContext {
  pieces: Piece[]
  settings: Settings
  projectName: string
  stock?: SheetStock[]
  /** Header date; default today (YYYY-MM-DD). */
  date?: string
  /** Default A4. Orientation is chosen per sheet. */
  paper?: PaperSize
}

export interface ExportPageOptions {
  /** Include the job summary page first (default false; nothing in the UI asks for it). */
  summary?: boolean
  /** Include the cutting sheets (default true). */
  sheets?: boolean
}

export interface ExportPage {
  svg: string
  wMm: number
  hMm: number
  /** File-name stem, e.g. "summary", "sheet-1", "sheet-1-p2". */
  name: string
}

export function exportPages(layout: Layout, ctx: ExportContext, opts: ExportPageOptions = {}): ExportPage[] {
  const date = ctx.date ?? today()
  const paper = ctx.paper ?? 'A4'
  const pages: ExportPage[] = []
  if (opts.summary ?? false) {
    const page = paperMm(paper, 'portrait')
    pages.push({
      svg: summarySvg(layout, { ...ctx, date, pageMm: page }),
      wMm: page.w,
      hMm: page.h,
      name: 'summary',
    })
  }
  if (opts.sheets ?? true) {
    layout.sheets.forEach((sheet, i) => {
      const base = {
        pieces: ctx.pieces,
        settings: ctx.settings,
        projectName: ctx.projectName,
        date,
        sheetIndex: i,
        sheetCount: layout.sheets.length,
      }
      const pageMm = choosePageMm(sheet, base, paper)
      cuttingSheetPages(sheet, { ...base, pageMm }).forEach((svg, k) =>
        pages.push({
          svg,
          wMm: pageMm.w,
          hMm: pageMm.h,
          name: k === 0 ? `sheet-${i + 1}` : `sheet-${i + 1}-p${k + 1}`,
        }),
      )
    })
  }
  return pages
}

/** A safe file-name stem from a project name. */
export function fileStem(projectName: string): string {
  const s = projectName
    .trim()
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
  return s || 'cutting-plan'
}
