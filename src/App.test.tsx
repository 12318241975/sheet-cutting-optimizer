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
