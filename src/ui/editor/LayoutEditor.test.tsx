import { act, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { benchmark } from '../../../tests/fixtures/jobs'
import { stripPacker } from '../../solver/strip'
import type { Layout, Settings } from '../../types'
import { createEditorStore } from './editorStore'
import { LayoutEditor } from './LayoutEditor'
import { pinwheel } from './testing'

const settings: Settings = { ...benchmark.settings, sort: 'area' }
const solved = stripPacker.pack(benchmark.pieces, benchmark.stock, settings)
const placed = solved.sheets.reduce((n, s) => n + s.placements.length, 0)

function renderEditor(extra: Partial<Parameters<typeof LayoutEditor>[0]> = {}) {
  const store = createEditorStore()
  const onLayoutChange = vi.fn<(l: Layout, valid: boolean) => void>()
  const utils = render(
    <LayoutEditor
      initialLayout={solved}
      pieces={benchmark.pieces}
      stock={benchmark.stock}
      settings={settings}
      onLayoutChange={onLayoutChange}
      store={store}
      {...extra}
    />,
  )
  return { ...utils, store, onLayoutChange }
}

describe('LayoutEditor', () => {
  it('renders every sheet, every piece, stats and the tray', () => {
    const { container, onLayoutChange } = renderEditor()
    expect(screen.getByText(`Sheet 1 of ${solved.sheets.length}`)).toBeInTheDocument()
    expect(container.querySelectorAll('svg.editor-sheet')).toHaveLength(solved.sheets.length)
    expect(container.querySelectorAll('[data-uid]')).toHaveLength(placed)
    expect(screen.getByText('Utilization')).toBeInTheDocument()
    expect(screen.getByText(/Unplaced \(0\)/)).toBeInTheDocument()
    expect(screen.getByText('Valid')).toBeInTheDocument()
    expect(onLayoutChange).toHaveBeenLastCalledWith(solved, true)
  })

  it('selects with Enter, sends to the tray with Delete, undoes with Ctrl+Z', () => {
    const { container, store, onLayoutChange } = renderEditor()
    const first = container.querySelector('[data-uid]') as SVGGElement
    const uid = first.getAttribute('data-uid')!
    fireEvent.keyDown(first, { key: 'Enter' })
    expect(store.getState().selection).toEqual([uid])
    expect(first.getAttribute('aria-pressed')).toBe('true')

    fireEvent.keyDown(first, { key: 'Delete' })
    expect(screen.getByText(/Unplaced \(1\)/)).toBeInTheDocument()
    expect(container.querySelectorAll('[data-uid]')).toHaveLength(placed - 1)
    expect(onLayoutChange).toHaveBeenLastCalledWith(store.getState().layout, true)

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    expect(store.getState().layout).toBe(solved)
    expect(container.querySelectorAll('[data-uid]')).toHaveLength(placed)
    fireEvent.keyDown(window, { key: 'Z', ctrlKey: true, shiftKey: true })
    expect(screen.getByText(/Unplaced \(1\)/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Reset to solver result' }))
    expect(store.getState().layout).toBe(solved)
  })

  it('ignores shortcuts while typing in an input', () => {
    const { container, store } = renderEditor()
    const first = container.querySelector('[data-uid]') as SVGGElement
    fireEvent.keyDown(first, { key: 'Enter' })
    const input = document.createElement('input')
    document.body.appendChild(input)
    fireEvent.keyDown(input, { key: 'Delete' })
    fireEvent.keyDown(input, { key: 'r' })
    expect(store.getState().layout).toBe(solved)
    input.remove()
  })

  it('places a tray piece with the Place button', () => {
    const { container, store } = renderEditor()
    const first = container.querySelector('[data-uid]') as SVGGElement
    fireEvent.keyDown(first, { key: ' ' })
    fireEvent.keyDown(first, { key: 'Backspace' })
    fireEvent.click(screen.getByRole('button', { name: 'Place' }))
    expect(store.getState().layout!.unplaced).toHaveLength(0)
    expect(store.getState().valid).toBe(true)
  })

  it('warns about a non-guillotine sheet and offers Stop cuts when partial cuts are off', () => {
    const onSwitch = vi.fn()
    const { store } = renderEditor({
      initialLayout: pinwheel.layout,
      pieces: pinwheel.pieces,
      stock: pinwheel.stock,
      settings: pinwheel.settings,
      onSwitchPartialCuts: onSwitch,
    })
    expect(screen.queryByText(/guillotine/)).not.toBeInTheDocument()
    act(() => {
      store.getState().drop(['d#0'], 'sheet-1', pinwheel.closeAt)
    })
    expect(screen.getByRole('alert')).toHaveTextContent(/Sheet 1 can't be cut with straight full-length/)
    fireEvent.click(screen.getByRole('button', { name: 'Switch to Stop cuts' }))
    expect(onSwitch).toHaveBeenCalledOnce()
  })

  it('counts non-guillotine sheets when partial cuts are allowed', () => {
    const { store } = renderEditor({
      initialLayout: pinwheel.layout,
      pieces: pinwheel.pieces,
      stock: pinwheel.stock,
      settings: { ...pinwheel.settings, partialCuts: 'stop' },
    })
    act(() => {
      store.getState().drop(['d#0'], 'sheet-1', pinwheel.closeAt)
    })
    expect(screen.getByText(/1 sheet need partial/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Switch to Stop cuts' })).not.toBeInTheDocument()
  })

  it('offers Re-solve the rest with the locked layout', () => {
    const onResolveRest = vi.fn<(l: Layout) => void>()
    const { store } = renderEditor({ onResolveRest })
    const uid = solved.sheets[0].placements[0].uid
    act(() => store.getState().toggleLock([uid]))
    fireEvent.click(screen.getByRole('button', { name: /Re-solve the rest/ }))
    const locked = onResolveRest.mock.calls[0][0]
    expect(locked.sheets.flatMap((s) => s.placements).map((p) => p.uid)).toEqual([uid])
  })
})
