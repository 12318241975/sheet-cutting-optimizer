import { useMemo } from 'react'
import './App.css'
import { applyRotationOverrides, findOversize, parsePieces, parseStock } from './parser'
import { useInputs } from './state/store'
import { InputsPanel } from './ui/inputs/InputsPanel'
import { SettingsPanel } from './ui/inputs/SettingsPanel'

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
            <button type="button" className="solve-button" disabled={!canSolve}>
              Solve
            </button>
            <span className="solve-summary">
              {totalPieces} pieces in {parsed.pieces.length} sizes · {parsed.stock.length} sheet sizes
              {parsed.errors > 0 &&
                ` · fix ${parsed.errors} invalid line${parsed.errors > 1 ? 's' : ''} first`}
              {parsed.oversize.length > 0 && ` · ${parsed.oversize.length} size(s) larger than every sheet`}
            </span>
          </div>
          <p className="placeholder">Solving arrives in Milestone 2.</p>
        </main>
      </div>
    </div>
  )
}

export default App
