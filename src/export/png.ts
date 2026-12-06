/**
 * PNG export: each SVG page drawn to a canvas at 300 dpi. Browser only.
 */
import type { Layout } from '../types'
import { exportPages, type ExportContext, type ExportPageOptions } from './pages'

/** Pixels for a length in mm at `dpi`. */
export function mmToPx(mm: number, dpi: number): number {
  return Math.round((mm / 25.4) * dpi)
}

/** Render one SVG page (1 user unit = 1 mm) to a PNG at `dpi`. */
export async function exportPng(svg: string, widthMm: number, heightMm: number, dpi = 300): Promise<Blob> {
  const w = mmToPx(widthMm, dpi)
  const h = mmToPx(heightMm, dpi)
  // Pixel size on the root so the browser rasterises at full resolution.
  const sized = svg.replace(/^<svg([^>]*?) width="[^"]*" height="[^"]*"/, `<svg$1 width="${w}" height="${h}"`)
  const url = URL.createObjectURL(new Blob([sized], { type: 'image/svg+xml;charset=utf-8' }))
  try {
    const img = new Image()
    img.decoding = 'async'
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve()
      img.onerror = () => reject(new Error('Could not draw the page image.'))
      img.src = url
    })
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const g = canvas.getContext('2d')
    if (!g) throw new Error('Canvas is not available.')
    g.fillStyle = '#fff'
    g.fillRect(0, 0, w, h)
    g.drawImage(img, 0, 0, w, h)
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG encoding failed.'))), 'image/png'),
    )
  } finally {
    URL.revokeObjectURL(url)
  }
}

export interface NamedBlob {
  filename: string
  blob: Blob
}

/**
 * One PNG per page: summary (only with `summary: true`), then each sheet (long cut lists add
 * "-p2" pages). File names: `<stem>-summary.png`, `<stem>-sheet-1.png`, …
 */
export async function exportSheetPngs(
  layout: Layout,
  ctx: ExportContext,
  opts: ExportPageOptions & { dpi?: number; stem?: string } = {},
): Promise<NamedBlob[]> {
  const out: NamedBlob[] = []
  for (const p of exportPages(layout, ctx, opts)) {
    const blob = await exportPng(p.svg, p.wMm, p.hMm, opts.dpi ?? 300)
    out.push({ filename: `${opts.stem ?? 'cutting-plan'}-${p.name}.png`, blob })
  }
  return out
}
