import { useCallback, useEffect, useMemo, useState } from 'react'
import './App.css'
import { applyRotationOverrides, findOversize, parsePieces, parseStock } from './parser'
import { stripPacker } from './solver/strip'
import { useInputs } from './state/store'
import type { Layout, Piece, Settings, SheetStock } from './types'
import { InputsPanel } from './ui/inputs/InputsPanel'
import { SettingsPanel } from './ui/inputs/SettingsPanel'
import { ResultsView } from './ui/results/ResultsView'

interface Solved {
  layout: Layout
  pieces: Piece[]
  stock: SheetStock[]
  settings: Settings
  /** Inputs the result was solved from, to flag a stale result. */
  key: string
}

function runSolve(parsed: { pieces: Piece[]; stock: SheetStock[] }, base: Settings, key: string): Solved {
  // Milestone 2: a single algorithm (strip packing, area sort).
  const settings: Settings = { ...base, sort: 'area' }
  const layout = stripPacker.pack(parsed.pieces, parsed.stock, settings)
  return { layout, pieces: parsed.pieces, stock: parsed.stock, settings, key }
}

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
  const [solved, setSolved] = useState<Solved | null>(() =>
    // `#autosolve` in the URL solves on load (used for screenshots and demos).
    canSolve && window.location.hash === '#autosolve' ? runSolve(parsed, s.settings, inputKey) : null,
  )

  const solve = useCallback(() => {
    if (canSolve) setSolved(runSolve(parsed, s.settings, inputKey))
  }, [canSolve, parsed, s.settings, inputKey])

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
          {stale && <p className="stale-note">Inputs changed since this result. Solve again to update it.</p>}
          {solved ? (
            <ResultsView
              layout={solved.layout}
              pieces={solved.pieces}
              stock={solved.stock}
              settings={solved.settings}
            />
          ) : (
            <p className="placeholder">Enter pieces and sheets, then press Solve (Ctrl+Enter).</p>
          )}
        </main>
      </div>
    </div>
  )
}

export default App
