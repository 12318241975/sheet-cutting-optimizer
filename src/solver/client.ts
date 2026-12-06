/**
 * Main-thread side of the solver worker.
 *
 * `solveInWorker` starts a fresh worker per solve and calls the handlers as
 * messages arrive; `cancel()` terminates the worker (no further callbacks).
 * Where `Worker` does not exist (jsdom tests, very old browsers) it falls
 * back to running the portfolio on the main thread, asynchronously (next
 * macrotask) and without the improvement pass.
 */
import {
  runSolveJob,
  type PortfolioResult,
  type SolveInput,
  type SolveMessage,
  type SolvePhase,
} from './portfolio'
import type { SolveRequest } from './solver.worker'

export interface SolveHandlers {
  /** progress 0–1 within the phase; phase 'improve' = the improvement pass. */
  onProgress?(progress: number, label: string, phase: SolvePhase): void
  /** First option set, as soon as the portfolio finishes. */
  onResult(result: PortfolioResult): void
  /** A better option set from the improvement pass (replaces the last one). */
  onImproved?(result: PortfolioResult): void
  /** The solve finished (after the improvement pass). */
  onDone?(): void
  onError?(message: string): void
}

export interface SolveHandle {
  cancel(): void
}

export interface SolveInWorkerOptions {
  /** Skip the worker even if available (tests). */
  forceSync?: boolean
}

function dispatch(m: SolveMessage, h: SolveHandlers): boolean {
  switch (m.type) {
    case 'progress':
      h.onProgress?.(m.progress, m.label, m.phase)
      return false
    case 'result':
      h.onResult(m.result)
      return false
    case 'improved':
      h.onImproved?.(m.result)
      return false
    case 'done':
      h.onDone?.()
      return true
    case 'error':
      h.onError?.(m.message)
      return true
  }
}

export function solveInWorker(
  input: SolveInput,
  handlers: SolveHandlers,
  opts: SolveInWorkerOptions = {},
): SolveHandle {
  let worker: Worker | null = null
  if (!opts.forceSync && typeof Worker !== 'undefined') {
    try {
      worker = new Worker(new URL('./solver.worker.ts', import.meta.url), { type: 'module' })
    } catch {
      worker = null
    }
  }

  if (!worker) {
    let cancelled = false
    const timer = setTimeout(() => {
      runSolveJob(
        input,
        (m) => {
          if (!cancelled) dispatch(m, handlers)
        },
        { improve: false },
      )
    }, 0)
    return {
      cancel() {
        cancelled = true
        clearTimeout(timer)
      },
    }
  }

  const w = worker
  let finished = false
  const stop = () => {
    finished = true
    w.terminate()
  }
  w.onmessage = (e: MessageEvent<SolveMessage>) => {
    if (finished) return
    if (dispatch(e.data, handlers)) stop()
  }
  w.onerror = (e: ErrorEvent) => {
    if (finished) return
    e.preventDefault()
    stop()
    handlers.onError?.(e.message || 'The solver crashed')
  }
  const req: SolveRequest = { type: 'solve', input }
  w.postMessage(req)
  return { cancel: stop }
}

/**
 * Solve on the calling thread and return the final option set (the improved
 * one if the improvement pass ran and found something). Throws on error.
 */
export function solveSync(input: SolveInput, opts: { improve?: boolean } = {}): PortfolioResult {
  let result: PortfolioResult | null = null
  let error: string | null = null
  runSolveJob(
    input,
    (m) => {
      if (m.type === 'result' || m.type === 'improved') result = m.result
      if (m.type === 'error') error = m.message
    },
    { improve: opts.improve ?? false },
  )
  if (error !== null) throw new Error(error)
  if (!result) throw new Error('No result')
  return result
}
