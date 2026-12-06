/**
 * Solver Web Worker. Receives one `{ type: 'solve', input }` request and
 * streams `SolveMessage`s back (progress, result, improved, done | error).
 * The main thread cancels by terminating the worker.
 */
import { runSolveJob, type SolveInput, type SolveMessage } from './portfolio'

export interface SolveRequest {
  type: 'solve'
  input: SolveInput
}

const post = (m: SolveMessage) => (self as unknown as { postMessage(m: SolveMessage): void }).postMessage(m)

self.onmessage = (e: MessageEvent<SolveRequest>) => {
  if (e.data?.type !== 'solve') {
    post({ type: 'error', message: 'Unknown request' })
    return
  }
  runSolveJob(e.data.input, post)
}
