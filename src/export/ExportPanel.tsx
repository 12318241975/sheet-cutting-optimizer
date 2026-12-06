/**
 * Export panel: project name, PDF / PNG export, and project save / load.
 *
 * The export code (and jsPDF / svg2pdf.js behind it) is imported on demand
 * when a button is pressed, so none of it is in the main bundle.
 * Exports are disabled while `valid` is false (the editor reports overlapping
 * or off-sheet pieces) or when there is no layout; Save / Load always work.
 */
import { useRef, useState } from 'react'
import type { Layout, Piece, Settings, SheetStock } from '../types'
import './exportPanel.css'

export interface ExportPanelProps {
  /** The layout to export (the editor's current one), or null before solving. */
  layout: Layout | null
  /** False while the layout has overlaps or pieces off a sheet. */
  valid: boolean
  /** Why exporting is blocked, shown when `valid` is false. */
  invalidReason?: string
  pieces: Piece[]
  stock?: SheetStock[]
  settings: Settings
  projectName: string
  onProjectNameChange(name: string): void
  /** Return the project JSON to save (see `serializeProject`). */
  onSaveProject(): string
  /** Apply a loaded project file. Return an error message, or null on success (see `parseProject`). */
  onLoadProject(json: string): string | null
}

type Status = { kind: 'busy' | 'ok' | 'error'; text: string } | null

export function ExportPanel(props: ExportPanelProps) {
  const { layout, valid, projectName } = props
  const [status, setStatus] = useState<Status>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const busy = status?.kind === 'busy'

  const blockReason =
    layout === null
      ? 'Solve first to export a cutting plan.'
      : !valid
        ? (props.invalidReason ?? 'Fix overlapping or off-sheet pieces (shown in red) before exporting.')
        : layout.sheets.length === 0
          ? 'The layout has no sheets to export.'
          : null
  const exportDisabled = blockReason !== null || busy

  const ctx = () => ({
    pieces: props.pieces,
    stock: props.stock,
    settings: props.settings,
    projectName,
  })

  async function run(label: string, task: () => Promise<string>) {
    setStatus({ kind: 'busy', text: `${label}…` })
    try {
      setStatus({ kind: 'ok', text: await task() })
    } catch (e) {
      setStatus({ kind: 'error', text: `${label} failed: ${e instanceof Error ? e.message : String(e)}` })
    }
  }

  const exportPdf = (summaryOnly: boolean) =>
    run(summaryOnly ? 'Summary PDF' : 'Export PDF', async () => {
      const [{ exportPdf }, { downloadBlob }, { fileStem }] = await Promise.all([
        import('./pdf'),
        import('./download'),
        import('./pages'),
      ])
      const blob = await exportPdf(layout!, ctx(), summaryOnly ? { sheets: false } : {})
      const name = `${fileStem(projectName)}${summaryOnly ? '-summary' : ''}.pdf`
      downloadBlob(blob, name)
      return `Saved ${name}.`
    })

  const exportPngs = () =>
    run('Export PNGs', async () => {
      const [{ exportSheetPngs }, { downloadAll }, { fileStem }] = await Promise.all([
        import('./png'),
        import('./download'),
        import('./pages'),
      ])
      const files = await exportSheetPngs(layout!, ctx(), { stem: fileStem(projectName) })
      await downloadAll(files)
      return `Saved ${files.length} PNG file${files.length === 1 ? '' : 's'} (300 dpi).`
    })

  const save = () =>
    run('Save project', async () => {
      const [{ downloadText }, { fileStem }] = await Promise.all([import('./download'), import('./pages')])
      const name = `${fileStem(projectName)}.json`
      downloadText(props.onSaveProject(), name)
      return `Saved ${name}.`
    })

  const load = async (file: File) => {
    setStatus(null)
    let textContent: string
    try {
      textContent = await file.text()
    } catch {
      setStatus({ kind: 'error', text: `Could not read ${file.name}.` })
      return
    }
    const err = props.onLoadProject(textContent)
    setStatus(err ? { kind: 'error', text: err } : { kind: 'ok', text: `Loaded ${file.name}.` })
  }

  return (
    <section className="export-panel" aria-label="Export">
      <label className="export-name">
        <span>Project name</span>
        <input
          type="text"
          value={projectName}
          placeholder="Untitled project"
          maxLength={120}
          onChange={(e) => props.onProjectNameChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.preventDefault()
          }}
        />
      </label>
      <div className="export-buttons" role="group" aria-label="Export cutting plan">
        <button
          type="button"
          data-shortcut="export-pdf"
          disabled={exportDisabled}
          title={blockReason ?? undefined}
          onClick={() => exportPdf(false)}
        >
          Export PDF
        </button>
        <button type="button" disabled={exportDisabled} title={blockReason ?? undefined} onClick={exportPngs}>
          Export PNGs
        </button>
        <button
          type="button"
          disabled={exportDisabled}
          title={blockReason ?? undefined}
          onClick={() => exportPdf(true)}
        >
          Summary PDF
        </button>
      </div>
      {blockReason && (
        <p className="export-blocked" role="note">
          {blockReason}
        </p>
      )}
      <div className="export-buttons" role="group" aria-label="Project file">
        <button type="button" data-shortcut="save-project" disabled={busy} onClick={save}>
          Save project
        </button>
        <button
          type="button"
          data-shortcut="load-project"
          disabled={busy}
          onClick={() => fileInput.current?.click()}
        >
          Load project
        </button>
        <input
          ref={fileInput}
          type="file"
          accept=".json,application/json"
          hidden
          data-testid="project-file-input"
          onChange={(e) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (f) void load(f)
          }}
        />
      </div>
      {status && (
        <p
          className={`export-status export-status-${status.kind}`}
          role={status.kind === 'error' ? 'alert' : 'status'}
        >
          {status.text}
        </p>
      )}
    </section>
  )
}
