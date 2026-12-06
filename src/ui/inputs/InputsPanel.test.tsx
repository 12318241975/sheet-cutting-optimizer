import { fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type Settings } from '../../types'
import { InputsPanel } from './InputsPanel'

function setup(over: Partial<Parameters<typeof InputsPanel>[0]> = {}) {
  const props = {
    piecesText: '600x400x4, side panel\n300x300x10',
    stockText: '1220x2440x3',
    onPiecesTextChange: vi.fn(),
    onStockTextChange: vi.fn(),
    settings: DEFAULT_SETTINGS as Settings,
    rotationOverrides: {} as Record<string, boolean>,
    onRotationOverridesChange: vi.fn(),
    ...over,
  }
  const utils = render(<InputsPanel {...props} />)
  return { ...utils, props }
}

describe('InputsPanel', () => {
  it('shows placeholders with the brief examples', () => {
    setup({ piecesText: '', stockText: '' })
    expect(screen.getByLabelText('Required pieces')).toHaveAttribute(
      'placeholder',
      expect.stringContaining('600x400x4, side panel'),
    )
    expect(screen.getByLabelText('Sheet inventory')).toHaveAttribute(
      'placeholder',
      expect.stringContaining('1000x2000x*'),
    )
  })

  it('passes text edits up', () => {
    const { props } = setup()
    fireEvent.change(screen.getByLabelText('Required pieces'), { target: { value: '1x1' } })
    expect(props.onPiecesTextChange).toHaveBeenCalledWith('1x1')
    fireEvent.change(screen.getByLabelText('Sheet inventory'), { target: { value: '2x2' } })
    expect(props.onStockTextChange).toHaveBeenCalledWith('2x2')
  })

  it('lists invalid lines with line number and reason, and marks the gutter', () => {
    const { container } = setup({ piecesText: '600x400\n\n600x0\nfoo', stockText: '1220x2440x0' })
    const pieceErrors = screen.getByRole('list', { name: 'Required pieces errors' })
    expect(within(pieceErrors).getByText('Line 3: width must be a positive number')).toBeInTheDocument()
    expect(within(pieceErrors).getAllByRole('listitem')).toHaveLength(2)
    const stockErrors = screen.getByRole('list', { name: 'Sheet inventory errors' })
    expect(within(stockErrors).getByText('Line 1: quantity must be a whole number ≥ 1')).toBeInTheDocument()
    const bad = container.querySelectorAll('.inputs-gutter .is-bad')
    expect([...bad].map((el) => el.textContent)).toEqual(['3', '4', '1'])
  })

  it('shows no error list when everything parses', () => {
    setup()
    expect(screen.queryByRole('list', { name: 'Required pieces errors' })).toBeNull()
  })

  it('Enter in a textarea does not bubble to solve shortcuts and there is no form', () => {
    const onKeyDown = vi.fn()
    const { container } = render(
      <div onKeyDown={onKeyDown}>
        <InputsPanel
          piecesText=""
          stockText=""
          onPiecesTextChange={() => {}}
          onStockTextChange={() => {}}
          settings={DEFAULT_SETTINGS}
          rotationOverrides={{}}
          onRotationOverridesChange={() => {}}
        />
      </div>,
    )
    expect(container.querySelector('form')).toBeNull()
    const ta = screen.getByLabelText('Required pieces')
    // Not prevented: Enter must still insert a newline.
    expect(fireEvent.keyDown(ta, { key: 'Enter' })).toBe(true)
    fireEvent.keyDown(screen.getByLabelText('Sheet inventory'), { key: 'Enter' })
    expect(onKeyDown).not.toHaveBeenCalled()
  })

  it('previews parsed pieces with sizes in mm', () => {
    setup({ piecesText: '600.5x400x4, side panel' })
    const table = screen.getByRole('table', { name: 'Parsed pieces' })
    expect(within(table).getByText('600.5 × 400')).toBeInTheDocument()
    expect(within(table).getByText('side panel')).toBeInTheDocument()
    expect(within(table).getByText('4')).toBeInTheDocument()
  })

  it('rotation checkbox defaults to the global setting and updates overrides', () => {
    const { props, rerender } = setup()
    const box = screen.getByRole('checkbox', { name: 'Can rotate 600 × 400 side panel' })
    expect(box).toBeChecked()
    fireEvent.click(box)
    expect(props.onRotationOverridesChange).toHaveBeenCalledWith({ '6000x4000|side panel': false })

    rerender(<InputsPanel {...props} settings={{ ...DEFAULT_SETTINGS, allowRotation: false }} />)
    expect(screen.getByRole('checkbox', { name: 'Can rotate 300 × 300' })).not.toBeChecked()
  })

  it('rotation checkbox reflects an existing override', () => {
    setup({ rotationOverrides: { '3000x3000|': false } })
    expect(screen.getByRole('checkbox', { name: 'Can rotate 300 × 300' })).not.toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Can rotate 600 × 400 side panel' })).toBeChecked()
  })

  it('round-trips overrides through a stateful parent', () => {
    function Harness() {
      const [o, setO] = useState<Record<string, boolean>>({})
      return (
        <InputsPanel
          piecesText="600x400"
          stockText=""
          onPiecesTextChange={() => {}}
          onStockTextChange={() => {}}
          settings={DEFAULT_SETTINGS}
          rotationOverrides={o}
          onRotationOverridesChange={setO}
        />
      )
    }
    render(<Harness />)
    const box = screen.getByRole('checkbox', { name: 'Can rotate 600 × 400' })
    fireEvent.click(box)
    expect(box).not.toBeChecked()
    fireEvent.click(box)
    expect(box).toBeChecked()
  })

  it('flags oversize pieces', () => {
    setup({ piecesText: '600x400\n3000x3000x2, table top', stockText: '1220x2440x3' })
    const table = screen.getByRole('table', { name: 'Parsed pieces' })
    const rows = within(table).getAllByRole('row')
    expect(within(rows[2]).getByText(/larger than every sheet/i)).toBeInTheDocument()
    expect(within(rows[1]).queryByText(/larger than every sheet/i)).toBeNull()
    expect(screen.getByText(/1 piece size is larger than every sheet/i)).toBeInTheDocument()
  })

  it('oversize check honours the rotation override', () => {
    const text = '2000x1000, long'
    const stock = '1220x2440'
    const { rerender, props } = setup({ piecesText: text, stockText: stock })
    expect(screen.queryByText(/larger than every sheet/i)).toBeNull()
    rerender(<InputsPanel {...props} rotationOverrides={{ '20000x10000|long': false }} />)
    expect(screen.getAllByText(/larger than every sheet/i).length).toBeGreaterThan(0)
  })
})
