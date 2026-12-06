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
    const result = await screen.findByRole('region', { name: 'Result' })
    expect(result).toBeInTheDocument()
    expect(screen.getAllByRole('img', { name: /^Sheet \d+$/ }).length).toBeGreaterThan(0)
    expect(screen.getByText('38 / 38')).toBeInTheDocument()
  })
})
