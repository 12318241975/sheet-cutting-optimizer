import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import './App.css'
import { applyRotationOverrides, findOversize, parsePieces, parseStock } from './parser'
import { solveInWorker, type SolveHandle } from './solver/client'
import { ExportPanel } from './export/ExportPanel'
import { parseProject, serializeProject } from './export/project'
import { optionFromLayout, type PortfolioOption, type SolvePhase } from './solver/portfolio'
import { useInputs } from './state/store'
import type { Piece, Settings, SheetStock } from './types'
import { InputsPanel } from './ui/inputs/InputsPanel'
import { SettingsPanel } from './ui/inputs/SettingsPanel'
import { OptionCards } from './ui/options/OptionCards'
import { SolveProgress } from './ui/options/SolveProgress'
import { LayoutEditor } from './ui/editor/LayoutEditor'
import { editorStore, useEditorLayout, useEditorValid } from './ui/editor/editorStore'

interface Solved {
  options: PortfolioOption[]
  pieces: Piece[]
  stock: SheetStock[]
  settings: Settings
  /** Inputs the result was solved from, to flag a stale result. */
  key: string
}

interface Progress {
  phase: SolvePhase | null
  value: number
  label: string
}

const IDLE: Progress = { phase: null, value: 0, label: '' }

function App() {
  const s = useInputs()

  const parsed = useMemo(() => {
    const pp = parsePieces(s.piecesText)
    const sp = parseStock(s.stockText)
    const pieces = applyRotationOverrides(pp.pieces, s.rotationOverrides)
    const oversize = findOversize(pieces, sp.stock, s.settings)
    return { pieces, stock: sp.stock, errors: pp.errors.length + sp.errors.length, oversize }
  }, [s.piecesText, s.stockText, s.rotationOverrides, s.settings])

  const totalPieces = parsed.pieces.reduce((n, p) => n + p.quantity, 0)
  const canSolve = parsed.pieces.length > 0 && parsed.stock.length > 0 && parsed.errors === 0
  const inputKey = JSON.stringify([parsed.pieces, parsed.stock, s.settings])
  const [solved, setSolved] = useState<Solved | null>(null)
  const [selected, setSelected] = useState(0)
  const [progress, setProgress] = useState<Progress>(IDLE)
  const [error, setError] = useState<string | null>(null)
  const handle = useRef<SolveHandle | null>(null)

  const solve = useCallback(() => {
    if (!canSolve) return
    handle.current?.cancel()
    setError(null)
    setProgress({ phase: 'portfolio', value: 0, label: 'Starting…' })
    const input = { pieces: parsed.pieces, stock: parsed.stock, settings: s.settings }
    const keep = (options: PortfolioOption[]) => setSolved({ ...input, options, key: inputKey })
    handle.current = solveInWorker(input, {
      onProgress: (value, label, phase) => setProgress({ phase, value, label }),
      onResult: (r) => {
        keep(r.options)
        setSelected(0)
      },
      onImproved: (r) => {
        // Never swap the layout out from under a user who has started editing.
        if (editorStore.getState().canUndo) return
        keep(r.options)
        setSelected(0)
      },
      onDone: () => setProgress(IDLE),
      onError: (m) => {
        setError(m)
        setProgress(IDLE)
      },
    })
  }, [canSolve, parsed, s.settings, inputKey])

  useEffect(() => () => handle.current?.cancel(), [])

  const editedLayout = useEditorLayout()
  const editValid = useEditorValid()
  const shownLayout = solved ? solved.options[Math.min(selected, solved.options.length - 1)].layout : null

  const saveProject = () =>
    serializeProject({
      name: s.projectName,
      piecesText: s.piecesText,
      stockText: s.stockText,
      settings: s.settings,
      rotationOverrides: s.rotationOverrides,
      layout: solved ? editedLayout : null,
      solverLayout: shownLayout,
    })

  const loadProject = (json: string): string | null => {
    const r = parseProject(json)
    if (!r.ok) return r.error
    const p = r.project
    handle.current?.cancel()
    setProgress(IDLE)
    s.setProjectName(p.name)
    s.setPiecesText(p.piecesText)
    s.setStockText(p.stockText)
    s.setSettings(p.settings)
    s.setRotationOverrides(p.rotationOverrides)
    const layout = p.layout ?? p.solverLayout
    if (!layout) {
      setSolved(null)
      return null
    }
    const pieces = applyRotationOverrides(parsePieces(p.piecesText).pieces, p.rotationOverrides)
    const stock = parseStock(p.stockText).stock
    const key = JSON.stringify([pieces, stock, p.settings])
    setSolved({
      options: [optionFromLayout(layout, pieces, stock, p.settings)],
      pieces,
      stock,
      settings: p.settings,
      key,
    })
    setSelected(0)
    return null
  }

  // The editor's guillotine warning offers to allow stop cuts.
  const setSettings = s.setSettings
  const currentSettings = s.settings
  const switchToStopCuts = useCallback(() => {
    setSettings({ ...currentSettings, partialCuts: 'stop' })
    setSolved((v) => v && { ...v, settings: { ...v.settings, partialCuts: 'stop' } })
  }, [setSettings, currentSettings])

  // `#autosolve` in the URL solves on load (used for screenshots and demos).
  useEffect(() => {
    if (window.location.hash !== '#autosolve') return
    const t = setTimeout(solve, 0)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Ctrl/Cmd+Enter solves from anywhere. Plain Enter never does.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault()
        solve()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [solve])

  const stale = solved !== null && solved.key !== inputKey

  return (
    <div className="app">
      <header className="app-header">
        <h1>Sheet Cutting Optimizer</h1>
        <span className="app-units">Units: mm</span>
      </header>
      <div className="app-body">
        <aside className="app-sidebar">
          <InputsPanel
            piecesText={s.piecesText}
            stockText={s.stockText}
            onPiecesTextChange={s.setPiecesText}
            onStockTextChange={s.setStockText}
            settings={s.settings}
            rotationOverrides={s.rotationOverrides}
            onRotationOverridesChange={s.setRotationOverrides}
          />
          <SettingsPanel settings={s.settings} onChange={s.setSettings} />
        </aside>
        <main className="app-main">
          <div className="solve-bar">
            <button
              type="button"
              className="solve-button"
              disabled={!canSolve}
              onClick={solve}
              title="Ctrl+Enter"
            >
              Solve
            </button>
            <span className="solve-summary">
              {totalPieces} pieces in {parsed.pieces.length} sizes · {parsed.stock.length} sheet sizes
              {parsed.errors > 0 &&
                ` · fix ${parsed.errors} invalid line${parsed.errors > 1 ? 's' : ''} first`}
              {parsed.oversize.length > 0 && ` · ${parsed.oversize.length} size(s) larger than every sheet`}
            </span>
          </div>
          <ExportPanel
            layout={solved ? editedLayout : null}
            valid={editValid}
            pieces={solved?.pieces ?? parsed.pieces}
            stock={solved?.stock ?? parsed.stock}
            settings={solved?.settings ?? s.settings}
            projectName={s.projectName}
            onProjectNameChange={s.setProjectName}
            onSaveProject={saveProject}
            onLoadProject={loadProject}
          />
          <SolveProgress phase={progress.phase} progress={progress.value} label={progress.label} />
          {error && (
            <p className="solve-error" role="alert">
              Solving failed: {error}
            </p>
          )}
          {stale && <p className="stale-note">Inputs changed since this result. Solve again to update it.</p>}
          {solved && solved.options.length > 0 ? (
            <>
              <OptionCards
                options={solved.options}
                selectedIndex={selected}
                onSelect={setSelected}
                pieces={solved.pieces}
                settings={solved.settings}
              />
              <LayoutEditor
                initialLayout={shownLayout!}
                pieces={solved.pieces}
                stock={solved.stock}
                settings={solved.settings}
                onSwitchPartialCuts={switchToStopCuts}
              />
            </>
          ) : (
            <p className="placeholder">Enter pieces and sheets, then press Solve (Ctrl+Enter).</p>
          )}
        </main>
      </div>
    </div>
  )
}

export default App
