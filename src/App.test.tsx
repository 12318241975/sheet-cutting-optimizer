import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import App from './App'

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
