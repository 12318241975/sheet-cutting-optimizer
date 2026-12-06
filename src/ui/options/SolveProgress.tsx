/**
 * Progress of a solve: a bar with the current run's label, and
 * "Improving…" during the randomized improvement pass.
 */
import type { SolvePhase } from '../../solver/portfolio'
import './options.css'

export interface SolveProgressProps {
  /** null = not solving (renders nothing). */
  phase: SolvePhase | null
  /** 0–1 within the phase. */
  progress: number
  label: string
}

export function SolveProgress({ phase, progress, label }: SolveProgressProps) {
  if (phase === null) return null
  const pct = Math.round(Math.max(0, Math.min(1, progress)) * 100)
  const text = phase === 'improve' ? 'Improving…' : `Solving… ${label}`
  return (
    <div className={`solve-progress ${phase}`} role="status">
      <div
        className="solve-progress-bar"
        role="progressbar"
        aria-label={phase === 'improve' ? 'Improving the best option' : 'Solving'}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
      >
        <div className="solve-progress-fill" style={{ width: `${pct}%` }} />
      </div>
      <span className="solve-progress-label">{text}</span>
    </div>
  )
}
