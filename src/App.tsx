import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import './App.css'
import { applyRotationOverrides, findOversize, parsePieces, parseStock } from './parser'
import { solveInWorker, type SolveHandle } from './solver/client'
import { usableOffcuts, withRebuiltTree } from './cutTree'
import { ExportPanel } from './export/ExportPanel'
import { checkProjectLayout, parseProject, serializeProject } from './export/project'
import { resolveRest } from './solver/resolve'
import { optionFromLayout, type PortfolioOption, type SolvePhase } from './solver/portfolio'
import { useInputs } from './state/store'
import type { Layout, Piece, Settings, SheetStock } from './types'
import { InputsPanel } from './ui/inputs/InputsPanel'
import { SettingsPanel } from './ui/inputs/SettingsPanel'
import { OptionCards } from './ui/options/OptionCards'
import { SolveProgress } from './ui/options/SolveProgress'
import { ShortcutsHelp } from './ui/ShortcutsHelp'
import { formatMm } from './units'
import { LayoutEditor } from './ui/editor/LayoutEditor'
import {
  editorStore,
  useEditorLayout,
  useEditorNonGuillotine,
  useEditorValid,
} from './ui/editor/editorStore'

interface Solved {
  options: PortfolioOption[]
  /** Hand edits per option, kept when the user switches between option cards. */
  edits: (Layout | null)[]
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

const SESSION_KEY = 'sco-session-v2'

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
  const selectedRef = useRef(0)
  useEffect(() => {
    selectedRef.current = selected
  }, [selected])

  const solve = useCallback(() => {
    if (!canSolve) return
    handle.current?.cancel()
    setError(null)
    setProgress({ phase: 'portfolio', value: 0, label: 'Starting…' })
    const input = { pieces: parsed.pieces, stock: parsed.stock, settings: s.settings }
    const keep = (options: PortfolioOption[]) => setSolved({ ...input, options, edits: [], key: inputKey })
    handle.current = solveInWorker(input, {
      onProgress: (value, label, phase) => setProgress({ phase, value, label }),
      onResult: (r) => {
        keep(r.options)
        setSelected(0)
      },
      onImproved: (r) => {
        // Never swap the layout out from under a user who has started editing
        // or has picked another option.
        if (editorStore.getState().canUndo || selectedRef.current !== 0) return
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
  const nonGuillotine = useEditorNonGuillotine()
  const exportWarning = (() => {
    if (!solved || solved.settings.partialCuts !== 'off' || !editedLayout || nonGuillotine.length === 0)
      return undefined
    const names = editedLayout.sheets
      .map((sh, i) => (nonGuillotine.includes(sh.id) ? `Sheet ${i + 1}` : null))
      .filter(Boolean)
      .join(', ')
    return `${names} can't be cut with straight full-length cuts; its cut list will be empty.`
  })()
  const shownIndex = solved ? Math.min(selected, solved.options.length - 1) : 0
  const shownLayout = solved ? solved.options[shownIndex].layout : null

  // Switching option cards keeps the hand edits of the option being left.
  const selectOption = (i: number) => {
    if (!solved || i === shownIndex) return
    const st = editorStore.getState()
    if (st.layout && st.canUndo) {
      const edits = [...solved.edits]
      edits[shownIndex] = st.layout
      setSolved({ ...solved, edits })
    }
    setSelected(i)
  }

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
    // Work everything out before touching any state, so a bad file changes nothing.
    let next: Solved | null = null
    try {
      const pieces = applyRotationOverrides(parsePieces(p.piecesText).pieces, p.rotationOverrides)
      const stock = parseStock(p.stockText).stock
      // Never trust stored cut trees: rebuild them from the placements.
      const rebuild = (l: Layout | null | undefined): Layout | null =>
        l ? { ...l, sheets: l.sheets.map((sh) => withRebuiltTree(sh, p.settings)), score: undefined } : null
      const edited = rebuild(p.layout)
      const original = rebuild(p.solverLayout) ?? edited
      for (const l of [edited, original]) {
        const problem = l && checkProjectLayout(l, pieces, stock)
        if (problem) return `The saved layout doesn't match the saved pieces: ${problem}`
      }
      if (original) {
        next = {
          options: [optionFromLayout(original, pieces, stock, p.settings)],
          edits: [edited && edited !== original ? edited : null],
          pieces,
          stock,
          settings: p.settings,
          key: JSON.stringify([pieces, stock, p.settings]),
        }
      }
    } catch (e) {
      return `Could not open this project: ${e instanceof Error ? e.message : String(e)}`
    }
    handle.current?.cancel()
    setProgress(IDLE)
    s.setProjectName(p.name)
    s.setPiecesText(p.piecesText)
    s.setStockText(p.stockText)
    s.setSettings(p.settings)
    s.setRotationOverrides(p.rotationOverrides)
    setSolved(next)
    setSelected(0)
    return null
  }

  // Last session: the current project (inputs + result + edits) is kept in
  // localStorage and reopened on the next visit.
  const sessionJson = useRef<string | null>(null)
  sessionJson.current = saveProject()
  useEffect(() => {
    const t = setTimeout(() => {
      try {
        if (sessionJson.current) localStorage.setItem(SESSION_KEY, sessionJson.current)
      } catch {
        // Storage full or unavailable: the session just isn't kept.
      }
    }, 400)
    return () => clearTimeout(t)
  })
  const restored = useRef(false)
  useEffect(() => {
    if (restored.current) return
    restored.current = true
    if (window.location.hash === '#autosolve') return
    const saved = localStorage.getItem(SESSION_KEY)
    if (saved) setTimeout(() => loadProject(saved), 0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // The editor's guillotine warning offers to allow stop cuts.
  const setSettings = s.setSettings
  const currentSettings = s.settings
  const switchToStopCuts = useCallback(() => {
    setSettings({ ...currentSettings, partialCuts: 'stop' })
    setSolved((v) => {
      if (!v) return v
      const settings: Settings = { ...v.settings, partialCuts: 'stop' }
      return { ...v, settings, key: JSON.stringify([v.pieces, v.stock, settings]) }
    })
  }, [setSettings, currentSettings])

  // `#autosolve` in the URL solves on load (used for screenshots and demos).
  useEffect(() => {
    if (window.location.hash !== '#autosolve') return
    const t = setTimeout(solve, 0)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Re-solve the rest: keep locked pieces, solve the others around them.
  // Applied to the editor as one undoable step.
  const onResolveRest = (locked: Layout) => {
    if (!solved) return
    const next = resolveRest(locked, solved.pieces, solved.stock, solved.settings)
    editorStore.getState().commit(next)
    editorStore.getState().setNotice('Re-solved around the locked pieces (Ctrl+Z to undo).')
  }

  // Usable offcuts of the current layout, grouped by size, as inventory lines.
  const offcutLines = useMemo(() => {
    if (!solved || !editedLayout) return []
    const counts = new Map<string, number>()
    for (const sheet of editedLayout.sheets)
      for (const o of usableOffcuts(sheet, solved.settings)) {
        const [a, b] = o.w >= o.h ? [o.w, o.h] : [o.h, o.w]
        const key = `${formatMm(a)}x${formatMm(b)}`
        counts.set(key, (counts.get(key) ?? 0) + 1)
      }
    return [...counts].map(([size, n]) => `${size}x${n}`)
  }, [solved, editedLayout])

  const [copied, setCopied] = useState(false)
  const copyOffcuts = async () => {
    if (offcutLines.length === 0) return
    // Same lines "Add to inventory" appends (WxHxQty), so they paste straight back in.
    const text = offcutLines.join('\n')
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      window.prompt('Copy the offcut sizes:', text)
    }
  }

  const addOffcutsToInventory = () => {
    if (offcutLines.length === 0) return
    s.setStockText([s.stockText.replace(/\s+$/, ''), ...offcutLines].join('\n'))
  }

  const [helpOpen, setHelpOpen] = useState(false)

  // Global shortcuts. Plain Enter never solves; "?" is ignored while typing.
  useEffect(() => {
    const click = (name: string) =>
      document.querySelector<HTMLButtonElement>(`[data-shortcut="${name}"]:not(:disabled)`)?.click()
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey
      const t = e.target as HTMLElement | null
      const typing = !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))
      if (mod && e.key === 'Enter') {
        e.preventDefault()
        solve()
      } else if (mod && !e.shiftKey && e.key.toLowerCase() === 's') {
        e.preventDefault()
        click('save-project')
      } else if (mod && !e.shiftKey && e.key.toLowerCase() === 'o') {
        e.preventDefault()
        click('load-project')
      } else if (mod && !e.shiftKey && e.key.toLowerCase() === 'p') {
        e.preventDefault()
        click('export-pdf')
      } else if (e.key === '?' && !mod && !typing) {
        e.preventDefault()
        setHelpOpen(true)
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
        <button
          type="button"
          className="help-button"
          onClick={() => setHelpOpen(true)}
          title="Keyboard shortcuts (?)"
        >
          ?
        </button>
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
            warning={exportWarning}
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
                selectedIndex={shownIndex}
                onSelect={selectOption}
                pieces={solved.pieces}
                settings={solved.settings}
              />
              <LayoutEditor
                initialLayout={shownLayout!}
                initialEdited={solved.edits[shownIndex]}
                pieces={solved.pieces}
                stock={solved.stock}
                settings={solved.settings}
                onSwitchPartialCuts={switchToStopCuts}
                onResolveRest={onResolveRest}
              />
              <div className="offcut-bar">
                <button
                  type="button"
                  disabled={offcutLines.length === 0}
                  onClick={addOffcutsToInventory}
                  title={offcutLines.join(', ')}
                >
                  Add {offcutLines.reduce((n, l) => n + Number(l.split('x')[2]), 0)} usable offcuts to
                  inventory
                </button>
                <button
                  type="button"
                  disabled={offcutLines.length === 0}
                  onClick={copyOffcuts}
                  title="Copy the usable offcut sizes to the clipboard"
                >
                  {copied ? 'Copied' : 'Copy offcut sizes'}
                </button>
                <span>Adding appends them to the sheet inventory for the next job.</span>
              </div>
            </>
          ) : (
            <p className="placeholder">Enter pieces and sheets, then press Solve (Ctrl+Enter).</p>
          )}
        </main>
      </div>
      <ShortcutsHelp open={helpOpen} onClose={() => setHelpOpen(false)} />
    </div>
  )
}

export default App
