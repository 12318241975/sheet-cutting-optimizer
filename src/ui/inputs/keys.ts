import type { KeyboardEvent } from 'react'

const isPlainEnter = (e: KeyboardEvent) => e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey

/**
 * Textareas: Enter inserts a newline as usual, but the key event stops here so
 * no app-level shortcut (e.g. Solve) sees it. Ctrl/Cmd+Enter still bubbles.
 */
export function keepEnterInTextarea(e: KeyboardEvent) {
  if (isPlainEnter(e)) e.stopPropagation()
}

/** Single-line inputs: Enter does nothing (no implicit form submit, no Solve). */
export function swallowEnter(e: KeyboardEvent) {
  if (isPlainEnter(e)) {
    e.preventDefault()
    e.stopPropagation()
  }
}
