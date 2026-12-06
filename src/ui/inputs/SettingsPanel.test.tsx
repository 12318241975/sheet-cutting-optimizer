import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type Settings } from '../../types'
import { SettingsPanel } from './SettingsPanel'

function setup(settings: Settings = DEFAULT_SETTINGS) {
  const onChange = vi.fn()
  const utils = render(<SettingsPanel settings={settings} onChange={onChange} />)
  return { ...utils, onChange }
}

function Harness({ spy }: { spy: (s: Settings) => void }) {
  const [s, setS] = useState(DEFAULT_SETTINGS)
  return (
    <SettingsPanel
      settings={s}
      onChange={(n) => {
        spy(n)
        setS(n)
      }}
    />
  )
}

describe('SettingsPanel', () => {
  it('shows defaults in mm', () => {
    setup()
    expect(screen.getByLabelText(/Kerf/)).toHaveValue('0')
    expect(screen.getByLabelText(/Edge trim/)).toHaveValue('0')
    expect(screen.getByLabelText(/Sheet thickness/)).toHaveValue('')
    expect(screen.getByLabelText('Minimum offcut width')).toHaveValue('50')
    expect(screen.getByLabelText('Minimum offcut height')).toHaveValue('50')
    expect(screen.getByText(/mm \(fixed\)/)).toBeInTheDocument()
  })

  it('converts mm input to 0.1 mm units', () => {
    const { onChange } = setup()
    fireEvent.change(screen.getByLabelText(/Kerf/), { target: { value: '3.2' } })
    expect(onChange).toHaveBeenLastCalledWith({ ...DEFAULT_SETTINGS, kerf: 32 })
    fireEvent.change(screen.getByLabelText(/Edge trim/), { target: { value: '10' } })
    expect(onChange).toHaveBeenLastCalledWith({ ...DEFAULT_SETTINGS, edgeTrim: 100 })
    fireEvent.change(screen.getByLabelText('Minimum offcut height'), { target: { value: '75' } })
    expect(onChange).toHaveBeenLastCalledWith({ ...DEFAULT_SETTINGS, minOffcut: { w: 500, h: 750 } })
  })

  it('shows units as mm', () => {
    setup({ ...DEFAULT_SETTINGS, kerf: 45, thickness: 180 })
    expect(screen.getByLabelText(/Kerf/)).toHaveValue('4.5')
    expect(screen.getByLabelText(/Sheet thickness/)).toHaveValue('18')
  })

  it('thickness: empty means null', () => {
    const { onChange } = setup({ ...DEFAULT_SETTINGS, thickness: 180 })
    fireEvent.change(screen.getByLabelText(/Sheet thickness/), { target: { value: '' } })
    expect(onChange).toHaveBeenLastCalledWith({ ...DEFAULT_SETTINGS, thickness: null })
  })

  it('ignores negative and non-numeric input without crashing', () => {
    const { onChange } = setup()
    const kerf = screen.getByLabelText(/Kerf/)
    fireEvent.change(kerf, { target: { value: '-2' } })
    fireEvent.change(kerf, { target: { value: 'abc' } })
    fireEvent.change(kerf, { target: { value: '' } })
    expect(onChange).not.toHaveBeenCalled()
    expect(kerf).toHaveAttribute('aria-invalid', 'true')
    fireEvent.blur(kerf)
    expect(kerf).toHaveValue('0')
    expect(kerf).toHaveAttribute('aria-invalid', 'false')
  })

  it('keeps a half-typed decimal in the box', () => {
    const spy = vi.fn()
    render(<Harness spy={spy} />)
    const kerf = screen.getByLabelText(/Kerf/)
    fireEvent.change(kerf, { target: { value: '3.' } })
    expect(kerf).toHaveValue('3.')
    fireEvent.change(kerf, { target: { value: '3.5' } })
    expect(kerf).toHaveValue('3.5')
    expect(spy).toHaveBeenLastCalledWith(expect.objectContaining({ kerf: 35 }))
  })

  it('selects and checkboxes update settings', () => {
    const { onChange } = setup()
    fireEvent.click(screen.getByLabelText('Allow rotation'))
    expect(onChange).toHaveBeenLastCalledWith({ ...DEFAULT_SETTINGS, allowRotation: false })
    fireEvent.change(screen.getByLabelText('Sheet priority'), { target: { value: 'largest-first' } })
    expect(onChange).toHaveBeenLastCalledWith({ ...DEFAULT_SETTINGS, sheetPriority: 'largest-first' })
    fireEvent.change(screen.getByLabelText('Options shown'), { target: { value: '6' } })
    expect(onChange).toHaveBeenLastCalledWith({ ...DEFAULT_SETTINGS, optionsShown: 6 })
    fireEvent.change(screen.getByLabelText('Sort method'), { target: { value: 'perimeter' } })
    expect(onChange).toHaveBeenLastCalledWith({ ...DEFAULT_SETTINGS, sort: 'perimeter' })
  })

  it('lists the 7 sorts plus Try all, and options 1–6', () => {
    setup()
    expect(screen.getByLabelText('Sort method').querySelectorAll('option')).toHaveLength(8)
    const opts = [...screen.getByLabelText('Options shown').querySelectorAll('option')].map((o) => o.value)
    expect(opts).toEqual(['1', '2', '3', '4', '5', '6'])
  })

  it('shows minimum stop-cut length only when partial cuts are on', () => {
    const spy = vi.fn()
    render(<Harness spy={spy} />)
    expect(screen.queryByLabelText(/Minimum stop cut/)).toBeNull()
    fireEvent.change(screen.getByLabelText('Partial cuts'), { target: { value: 'stop' } })
    expect(screen.getByLabelText(/Minimum stop cut/)).toHaveValue('50')
    fireEvent.change(screen.getByLabelText(/Minimum stop cut/), { target: { value: '80' } })
    expect(spy).toHaveBeenLastCalledWith(expect.objectContaining({ partialCuts: 'stop', minStopCut: 800 }))
  })

  it('edits score weights under Advanced', () => {
    const { onChange } = setup()
    expect(screen.getByText('Advanced').closest('details')).not.toBeNull()
    fireEvent.change(screen.getByLabelText('Cut count weight'), { target: { value: '0.2' } })
    expect(onChange).toHaveBeenLastCalledWith({
      ...DEFAULT_SETTINGS,
      weights: { ...DEFAULT_SETTINGS.weights, cutCount: 0.2 },
    })
  })

  it('Enter in a number field is swallowed (never submits or solves)', () => {
    const outer = vi.fn()
    render(
      <div onKeyDown={outer}>
        <SettingsPanel settings={DEFAULT_SETTINGS} onChange={() => {}} />
      </div>,
    )
    expect(fireEvent.keyDown(screen.getByLabelText(/Kerf/), { key: 'Enter' })).toBe(false)
    expect(outer).not.toHaveBeenCalled()
  })
})
