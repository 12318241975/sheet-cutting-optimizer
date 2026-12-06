import { useId, useState } from 'react'
import { swallowEnter } from './keys'

interface Props {
  label: string
  /** Shown after the box, e.g. "mm". */
  unit?: string
  /** Current value in display units (mm, or a plain number); null = empty. */
  value: number | null
  onChange(value: number | null): void
  min?: number
  max?: number
  /** Allow an empty box (value null). */
  optional?: boolean
  /** Require a value strictly greater than min. */
  exclusiveMin?: boolean
  integer?: boolean
  className?: string
}

const show = (v: number | null) => (v === null ? '' : String(v))

/**
 * A text box for one number. Keeps the user's draft text (so "3." can be
 * typed) and reports a value only when the draft is valid; invalid drafts are
 * marked aria-invalid and reset to the last good value on blur.
 */
export function NumberField(props: Props) {
  const { label, unit, value, onChange, className } = props
  const id = useId()
  const [draft, setDraft] = useState(show(value))
  const [shown, setShown] = useState(value)
  const parsed = parse(draft, props)

  // Follow outside changes, unless the draft already means the new value.
  if (value !== shown) {
    setShown(value)
    if (parsed === undefined || parsed !== value) setDraft(show(value))
  }

  return (
    <div className={`inputs-row ${className ?? ''}`}>
      <label htmlFor={id}>{label}</label>
      <span className="inputs-num">
        <input
          id={id}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          value={draft}
          aria-invalid={parsed === undefined}
          onChange={(e) => {
            const text = e.target.value
            setDraft(text)
            const v = parse(text, props)
            if (v !== undefined && v !== value) onChange(v)
          }}
          onBlur={() => setDraft(show(value))}
          onKeyDown={swallowEnter}
        />
        {unit && <span className="inputs-unit">{unit}</span>}
      </span>
    </div>
  )
}

/** The draft's value, null for an allowed empty box, undefined if invalid. */
function parse(text: string, p: Props): number | null | undefined {
  const t = text.trim()
  if (t === '') return p.optional ? null : undefined
  if (!/^(\d+\.?\d*|\.\d+)$/.test(t)) return undefined
  const n = Number(t)
  if (!Number.isFinite(n)) return undefined
  if (p.integer && !Number.isInteger(n)) return undefined
  const min = p.min ?? 0
  if (p.exclusiveMin ? n <= min : n < min) return undefined
  if (p.max !== undefined && n > p.max) return undefined
  return n
}
