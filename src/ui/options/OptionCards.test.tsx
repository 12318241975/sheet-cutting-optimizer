import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { benchmark } from '../../../tests/fixtures/jobs'
import { runPortfolio } from '../../solver/portfolio'
import { OptionCards } from './OptionCards'
import { SolveProgress } from './SolveProgress'

const result = runPortfolio(benchmark.pieces, benchmark.stock, benchmark.settings)

function setup(selectedIndex = 0) {
  const onSelect = vi.fn()
  render(
    <OptionCards
      options={result.options}
      selectedIndex={selectedIndex}
      onSelect={onSelect}
      pieces={benchmark.pieces}
      settings={benchmark.settings}
    />,
  )
  return onSelect
}

describe('OptionCards', () => {
  it('shows one radio card per option, the selected one checked', () => {
    setup(1)
    const group = screen.getByRole('radiogroup', { name: /options/i })
    const radios = within(group).getAllByRole('radio')
    expect(radios).toHaveLength(result.options.length)
    expect(radios[1]).toHaveAttribute('aria-checked', 'true')
    expect(radios[0]).toHaveAttribute('aria-checked', 'false')
    // Roving tab index: only the selected card is in the tab order.
    expect(radios[1]).toHaveAttribute('tabindex', '0')
    expect(radios[0]).toHaveAttribute('tabindex', '-1')
  })

  it('shows utilization, sheets, cuts, algorithm, sort and labels', () => {
    setup()
    const first = screen.getAllByRole('radio')[0]
    const o = result.options[0]
    expect(first).toHaveTextContent(`${(o.stats.utilization * 100).toFixed(1)}%`)
    expect(first).toHaveTextContent(`${o.stats.sheetsUsed} sheets`)
    expect(first).toHaveTextContent(`${o.stats.cutCount} cuts`)
    expect(first).toHaveTextContent(/strip|guillotine/i)
    expect(first).toHaveTextContent('Best score')
    // One thumbnail per sheet.
    expect(within(first).getAllByRole('img')).toHaveLength(o.layout.sheets.length)
  })

  it('shows every score term and the total', () => {
    setup()
    const tables = screen.getAllByRole('table')
    expect(tables).toHaveLength(result.options.length)
    const t = tables[0]
    for (const term of [
      'Utilization',
      'Sheets used',
      'Cuts',
      'Grouping',
      'Offcut quality',
      'Offcut position',
      'Total',
    ])
      expect(within(t).getByText(term)).toBeInTheDocument()
    expect(t).toHaveTextContent(result.options[0].layout.score!.total.toFixed(4))
  })

  it('selects by click and by arrow keys', () => {
    const onSelect = setup(0)
    const radios = screen.getAllByRole('radio')
    fireEvent.click(radios[2])
    expect(onSelect).toHaveBeenLastCalledWith(2)
    fireEvent.keyDown(radios[0], { key: 'ArrowRight' })
    expect(onSelect).toHaveBeenLastCalledWith(1)
    fireEvent.keyDown(radios[0], { key: 'ArrowLeft' })
    expect(onSelect).toHaveBeenLastCalledWith(result.options.length - 1)
    fireEvent.keyDown(radios[0], { key: 'End' })
    expect(onSelect).toHaveBeenLastCalledWith(result.options.length - 1)
  })

  it('renders nothing for no options', () => {
    const { container } = render(
      <OptionCards
        options={[]}
        selectedIndex={0}
        onSelect={() => {}}
        pieces={[]}
        settings={benchmark.settings}
      />,
    )
    expect(container).toBeEmptyDOMElement()
  })
})

describe('SolveProgress', () => {
  it('shows a progress bar with its label', () => {
    render(<SolveProgress phase="portfolio" progress={0.42} label="strip · area" />)
    const bar = screen.getByRole('progressbar')
    expect(bar).toHaveAttribute('aria-valuenow', '42')
    expect(screen.getByText(/strip · area/)).toBeInTheDocument()
  })

  it('says Improving… during the improvement pass', () => {
    render(<SolveProgress phase="improve" progress={0.5} label="" />)
    expect(screen.getByText(/Improving…/)).toBeInTheDocument()
  })

  it('renders nothing when idle', () => {
    const { container } = render(<SolveProgress phase={null} progress={0} label="" />)
    expect(container).toBeEmptyDOMElement()
  })
})
