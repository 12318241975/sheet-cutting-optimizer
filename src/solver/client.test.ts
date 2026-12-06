import { afterEach, describe, expect, it, vi } from 'vitest'
import { benchmark } from '../../tests/fixtures/jobs'
import { validateLayout } from '../../tests/validator'
import { solveInWorker, solveSync } from './client'
import type { PortfolioResult, SolveMessage } from './portfolio'

const input = { pieces: benchmark.pieces, stock: benchmark.stock, settings: benchmark.settings }

afterEach(() => vi.unstubAllGlobals())

describe('solveInWorker without Worker (fallback)', () => {
  it('runs asynchronously and calls onResult then onDone', async () => {
    expect(typeof Worker).toBe('undefined')
    const calls: string[] = []
    const result = await new Promise<PortfolioResult>((resolve) => {
      let r: PortfolioResult
      solveInWorker(input, {
        onProgress: () => calls.push('progress'),
        onResult: (res) => {
          calls.push('result')
          r = res
        },
        onDone: () => {
          calls.push('done')
          resolve(r)
        },
      })
      calls.push('returned')
    })
    expect(calls[0]).toBe('returned')
    expect(calls.slice(-2)).toEqual(['result', 'done'])
    expect(result.options.length).toBeGreaterThan(0)
    for (const o of result.options)
      expect(validateLayout(o.layout, input.pieces, input.stock, input.settings)).toEqual([])
  })

  it('cancel stops every callback', async () => {
    const onResult = vi.fn()
    const h = solveInWorker(input, { onResult })
    h.cancel()
    await new Promise((r) => setTimeout(r, 20))
    expect(onResult).not.toHaveBeenCalled()
  })

  it('reports errors', async () => {
    const message = await new Promise<string>((resolve) =>
      solveInWorker({ ...input, pieces: null as never }, { onResult: () => {}, onError: resolve }),
    )
    expect(message).toBeTruthy()
  })
})

describe('solveInWorker with a Worker', () => {
  class FakeWorker {
    static last: FakeWorker
    onmessage: ((e: MessageEvent<SolveMessage>) => void) | null = null
    onerror: ((e: ErrorEvent) => void) | null = null
    posted: unknown[] = []
    terminated = false
    constructor() {
      FakeWorker.last = this
    }
    postMessage(m: unknown) {
      this.posted.push(m)
    }
    terminate() {
      this.terminated = true
    }
    emit(m: SolveMessage) {
      this.onmessage?.({ data: m } as MessageEvent<SolveMessage>)
    }
  }

  it('posts the request, dispatches messages and terminates when done', () => {
    vi.stubGlobal('Worker', FakeWorker)
    const onProgress = vi.fn()
    const onResult = vi.fn()
    const onImproved = vi.fn()
    const onDone = vi.fn()
    solveInWorker(input, { onProgress, onResult, onImproved, onDone })
    const w = FakeWorker.last
    expect(w.posted).toEqual([{ type: 'solve', input }])
    const result = { options: [], runs: 0, distinct: 0, ms: 0 }
    w.emit({ type: 'progress', phase: 'portfolio', progress: 0.5, label: 'x' })
    w.emit({ type: 'result', result })
    w.emit({ type: 'progress', phase: 'improve', progress: 0.2, label: 'Improving…' })
    w.emit({ type: 'improved', result })
    w.emit({ type: 'done' })
    expect(onProgress).toHaveBeenCalledWith(0.5, 'x', 'portfolio')
    expect(onProgress).toHaveBeenCalledWith(0.2, 'Improving…', 'improve')
    expect(onResult).toHaveBeenCalledWith(result)
    expect(onImproved).toHaveBeenCalledWith(result)
    expect(onDone).toHaveBeenCalled()
    expect(w.terminated).toBe(true)
  })

  it('cancel terminates the worker and drops later messages', () => {
    vi.stubGlobal('Worker', FakeWorker)
    const onResult = vi.fn()
    const h = solveInWorker(input, { onResult })
    h.cancel()
    FakeWorker.last.emit({ type: 'result', result: { options: [], runs: 0, distinct: 0, ms: 0 } })
    expect(FakeWorker.last.terminated).toBe(true)
    expect(onResult).not.toHaveBeenCalled()
  })

  it('a worker crash becomes onError', () => {
    vi.stubGlobal('Worker', FakeWorker)
    const onError = vi.fn()
    solveInWorker(input, { onResult: () => {}, onError })
    FakeWorker.last.onerror?.({ message: 'boom', preventDefault: () => {} } as ErrorEvent)
    expect(onError).toHaveBeenCalledWith('boom')
    expect(FakeWorker.last.terminated).toBe(true)
  })
})

describe('solveSync', () => {
  it('returns the option set', () => {
    const r = solveSync(input)
    expect(r.options.length).toBeGreaterThan(0)
    expect(r.runs).toBe(56)
  })

  it('throws on bad input', () => {
    expect(() => solveSync({ ...input, pieces: null as never })).toThrow()
  })
})
