/**
 * Export module: cutting sheets and summary as SVG strings (pure), PDF / PNG
 * rendering (browser, loaded on demand), downloads, and project JSON.
 *
 * Import `pdf` / `png` lazily (`await import('./export/pdf')`) to keep jsPDF
 * out of the main bundle; ExportPanel already does.
 */
export {
  choosePageMm,
  cuttingSheetPages,
  cuttingSheetSvg,
  scaleFor,
  segmentsForSheet,
  sheetCuts,
  SCALES,
  type CuttingSheetContext,
  type SheetCut,
} from './cuttingSheetSvg'
export { summarySvg, type SummaryContext } from './summarySvg'
export { exportPages, fileStem, type ExportContext, type ExportPage, type ExportPageOptions } from './pages'
export {
  checkProjectLayout,
  parseProject,
  serializeProject,
  PROJECT_VERSION,
  type ParseResult,
  type Project,
  type ProjectInput,
} from './project'
export { ExportPanel, type ExportPanelProps } from './ExportPanel'
