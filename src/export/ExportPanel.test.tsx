import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { benchmark } from '../../tests/fixtures/jobs'
import { stripPacker } from '../solver/strip'
import { ExportPanel, type ExportPanelProps } from './ExportPanel'

const layout = stripPacker.pack(benchmark.pieces, benchmark.stock, { ...benchmark.settings, sort: 'area' })

function setup(over: Partial<ExportPanelProps> = {}) {
  const props: ExportPanelProps = {
    layout,
    valid: true,
    pieces: benchmark.pieces,
    settings: benchmark.settings,
    projectName: 'Job',
    onProjectNameChange: vi.fn(),
    onSaveProject: vi.fn(() => '{}'),
    onLoadProject: vi.fn(() => null),
    ...over,
  }
  render(<ExportPanel {...props} />)
  return props
}

const exportButtons = () => ['Export PDF', 'Export PNGs'].map((name) => screen.getByRole('button', { name }))

describe('ExportPanel', () => {
  it('enables exports for a valid layout', () => {
    setup()
    for (const b of exportButtons()) expect(b).toBeEnabled()
    expect(screen.queryByRole('note')).toBeNull()
    // The job summary page is no longer offered.
    expect(screen.queryByRole('button', { name: 'Summary PDF' })).toBeNull()
  })

  it('disables exports with a reason when the layout is invalid', () => {
    setup({ valid: false })
    for (const b of exportButtons()) {
      expect(b).toBeDisabled()
      expect(b).toHaveAttribute('title', expect.stringMatching(/overlapping/))
    }
    expect(screen.getByRole('note')).toHaveTextContent(/Fix overlapping/)
    // Save / load still work.
    expect(screen.getByRole('button', { name: 'Save project' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Load project' })).toBeEnabled()
  })

  it('disables exports before solving', () => {
    setup({ layout: null })
    for (const b of exportButtons()) expect(b).toBeDisabled()
    expect(screen.getByRole('note')).toHaveTextContent(/Solve first/)
  })

  it('shows an optional warning without blocking exports', () => {
    setup({ warning: "Sheet 2 can't be cut with straight full-length cuts" })
    const w = screen.getByText("Sheet 2 can't be cut with straight full-length cuts")
    expect(w).toHaveClass('export-warning')
    for (const b of exportButtons()) expect(b).toBeEnabled()
    // Above the export buttons.
    expect(w.compareDocumentPosition(exportButtons()[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('reports name changes', () => {
    const p = setup()
    fireEvent.change(screen.getByRole('textbox', { name: 'Project name' }), { target: { value: 'New' } })
    expect(p.onProjectNameChange).toHaveBeenCalledWith('New')
  })

  it('shows the error from a failed load', async () => {
    const p = setup({ onLoadProject: vi.fn(() => 'Project file is damaged: x') })
    const file = new File(['{"bad":1}'], 'p.json', { type: 'application/json' })
    fireEvent.change(screen.getByTestId('project-file-input'), { target: { files: [file] } })
    expect(await screen.findByRole('alert')).toHaveTextContent('Project file is damaged: x')
    expect(p.onLoadProject).toHaveBeenCalledWith('{"bad":1}')
  })
})
