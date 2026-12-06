/**
 * Multi-page vector PDF: one cutting sheet per page (the job summary page only
 * when asked for with `summary: true`).
 * jsPDF and svg2pdf.js are loaded on demand (dynamic import) so they stay out
 * of the main bundle. Needs a DOM (DOMParser): browser only.
 */
import type { Layout } from '../types'
import { exportPages, type ExportContext, type ExportPageOptions } from './pages'

/** Parse an SVG string into an element svg2pdf can read. */
function parseSvg(svg: string): SVGSVGElement {
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml')
  const err = doc.querySelector('parsererror')
  if (err) throw new Error(`Export page is not valid SVG: ${err.textContent ?? ''}`)
  return document.importNode(doc.documentElement, true) as unknown as SVGSVGElement
}

export async function exportPdf(
  layout: Layout,
  ctx: ExportContext,
  opts: ExportPageOptions = {},
): Promise<Blob> {
  const pages = exportPages(layout, ctx, opts)
  if (pages.length === 0) throw new Error('Nothing to export.')
  const [{ jsPDF }, { svg2pdf }] = await Promise.all([import('jspdf'), import('svg2pdf.js')])
  const orient = (w: number, h: number) => (w > h ? 'landscape' : 'portrait')
  const first = pages[0]
  const doc = new jsPDF({
    unit: 'mm',
    format: [first.wMm, first.hMm],
    orientation: orient(first.wMm, first.hMm),
    compress: true,
  })
  doc.setProperties({ title: ctx.projectName || 'Cutting plan', creator: 'Sheet Cutting Optimizer' })
  // svg2pdf reads computed styles, so the SVG is attached (off-screen) while it renders.
  const host = document.createElement('div')
  host.style.cssText = 'position:fixed;left:-10000px;top:0;width:0;height:0;overflow:hidden'
  document.body.appendChild(host)
  try {
    for (let i = 0; i < pages.length; i++) {
      const p = pages[i]
      if (i > 0) doc.addPage([p.wMm, p.hMm], orient(p.wMm, p.hMm))
      const el = parseSvg(p.svg)
      host.replaceChildren(el)
      await svg2pdf(el, doc, { x: 0, y: 0, width: p.wMm, height: p.hMm })
    }
  } finally {
    host.remove()
  }
  return doc.output('blob')
}
