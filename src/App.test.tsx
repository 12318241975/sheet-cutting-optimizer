import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import App from './App'
import { EXAMPLE_PIECES, EXAMPLE_STOCK, useInputs } from './state/store'
import { DEFAULT_SETTINGS } from './types'

// The app starts empty; these tests work on the example job.
beforeEach(() => {
  useInputs.setState({
    piecesText: EXAMPLE_PIECES,
    stockText: EXAMPLE_STOCK,
    settings: DEFAULT_SETTINGS,
    rotationOverrides: {},
    projectName: '',
  })
})

describe('App', () => {
  it('renders the title and the inputs with the example job', () => {
    render(<App />)
    expect(screen.getByRole('heading', { name: 'Sheet Cutting Optimizer' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Solve' })).toBeEnabled()
    expect(screen.getAllByText(/38 pieces in 3 sizes/).length).toBeGreaterThan(0)
  })

  it('solves the example job and draws every sheet', async () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Solve' }))
    expect(await screen.findByText(/Sheet 1 of \d+/)).toBeInTheDocument()
    expect(screen.getAllByRole('radio')[0]).toBeInTheDocument()
    expect(screen.getByText(/Unplaced \(0\)/)).toBeInTheDocument()
    expect(screen.getByText('Valid')).toBeInTheDocument()
  })
})

describe('App polish (M6)', () => {
  it('opens the shortcuts list with ? but not while typing', () => {
    render(<App />)
    fireEvent.keyDown(screen.getAllByRole('textbox')[0], { key: '?' })
    expect(screen.queryByRole('dialog', { hidden: false })).toBeNull()
    fireEvent.keyDown(window, { key: '?' })
    expect(screen.getByText('Keyboard shortcuts', { selector: 'h2' })).toBeInTheDocument()
  })

  it('adds usable offcuts to the sheet inventory', async () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Solve' }))
    const add = await screen.findByRole('button', { name: /usable offcuts to inventory/ })
    expect(add).toBeEnabled()
    const before = (screen.getAllByRole('textbox')[1] as HTMLTextAreaElement).value.split('\n').length
    fireEvent.click(add)
    const after = (screen.getAllByRole('textbox')[1] as HTMLTextAreaElement).value.split('\n').length
    expect(after).toBeGreaterThan(before)
  })
})

describe('App review fixes', () => {
  beforeEach(async () => {
    const { useInputs, EXAMPLE_PIECES, EXAMPLE_STOCK } = await import('./state/store')
    const { DEFAULT_SETTINGS } = await import('./types')
    useInputs.setState({
      piecesText: EXAMPLE_PIECES,
      stockText: EXAMPLE_STOCK,
      settings: DEFAULT_SETTINGS,
      rotationOverrides: {},
      projectName: '',
    })
  })

  it('keeps hand edits when switching between option cards', async () => {
    const { editorStore } = await import('./ui/editor/editorStore')
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Solve' }))
    await screen.findByText(/Sheet 1 of \d+/)
    const radios = screen.getAllByRole('radio')
    if (radios.length < 2) return
    const first = editorStore.getState().layout!.sheets[0].placements[0].uid
    editorStore.getState().toTray([first])
    expect(editorStore.getState().layout!.unplaced.map((u) => u.uid)).toContain(first)
    fireEvent.click(radios[1])
    expect(editorStore.getState().layout!.unplaced).toHaveLength(0)
    fireEvent.click(screen.getAllByRole('radio')[0])
    expect(editorStore.getState().layout!.unplaced.map((u) => u.uid)).toContain(first)
    // The edit is one undo step on top of the solver result.
    editorStore.getState().undo()
    expect(editorStore.getState().layout!.unplaced).toHaveLength(0)
  })

  it('reopens the last session from localStorage', async () => {
    const { serializeProject } = await import('./export/project')
    const { stripPacker } = await import('./solver/strip')
    const { parsePieces, parseStock } = await import('./parser')
    const { DEFAULT_SETTINGS } = await import('./types')
    const piecesText = '500x500x2, door'
    const stockText = '1220x2440x1'
    const layout = stripPacker.pack(parsePieces(piecesText).pieces, parseStock(stockText).stock, {
      ...DEFAULT_SETTINGS,
      sort: 'area',
    })
    localStorage.setItem(
      'sco-session-v2',
      serializeProject({
        name: 'Doors',
        piecesText,
        stockText,
        settings: DEFAULT_SETTINGS,
        rotationOverrides: {},
        layout,
        solverLayout: layout,
      }),
    )
    render(<App />)
    expect(await screen.findByText(/Sheet 1 of 1/)).toBeInTheDocument()
    expect(screen.getByDisplayValue('Doors')).toBeInTheDocument()
  })

  it('ignores a corrupt saved session without changing the inputs', async () => {
    localStorage.setItem('sco-session-v2', '{"app":"sheet-cutting-optimizer","version":1,"piecesText":5}')
    render(<App />)
    await new Promise((r) => setTimeout(r, 10))
    expect(screen.getAllByText(/38 pieces in 3 sizes/).length).toBeGreaterThan(0)
  })
})
