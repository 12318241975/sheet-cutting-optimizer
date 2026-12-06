import { useId, useRef } from 'react'
import { lineMessage, type ParsedLine } from '../../parser'
import { keepEnterInTextarea } from './keys'
import './inputs.css'

interface Props {
  label: string
  hint: string
  value: string
  placeholder: string
  onChange(text: string): void
  lines: ParsedLine<unknown>[]
}

/**
 * A textarea with a line-number gutter. A textarea cannot colour single lines,
 * so bad lines are marked red in the gutter and listed with their reason below.
 */
export function LinedTextarea({ label, hint, value, placeholder, onChange, lines }: Props) {
  const id = useId()
  const gutterRef = useRef<HTMLDivElement>(null)
  const byLine = new Map(lines.map((l) => [l.line, l]))
  const lineCount = Math.max(value.split('\n').length, 1)
  const errors = lines.filter((l) => l.error)
  const notes = lines.filter((l) => l.note)

  return (
    <div className="inputs-field">
      <label htmlFor={id} className="inputs-label">
        {label}
      </label>
      <div className="inputs-hint">{hint}</div>
      <div className="inputs-editor">
        <div className="inputs-gutter" ref={gutterRef} aria-hidden="true">
          {Array.from({ length: lineCount }, (_, i) => {
            const l = byLine.get(i + 1)
            const cls = l?.error ? 'is-bad' : l?.note ? 'is-note' : undefined
            return (
              <div key={i} className={cls} title={l?.error ?? l?.note}>
                {i + 1}
              </div>
            )
          })}
        </div>
        <textarea
          id={id}
          className="inputs-textarea"
          value={value}
          placeholder={placeholder}
          rows={6}
          wrap="off"
          spellCheck={false}
          autoComplete="off"
          aria-invalid={errors.length > 0}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={keepEnterInTextarea}
          onScroll={(e) => {
            if (gutterRef.current) gutterRef.current.scrollTop = e.currentTarget.scrollTop
          }}
        />
      </div>
      {errors.length > 0 && (
        <ul className="inputs-errors" aria-label={`${label} errors`}>
          {errors.map((l) => (
            <li key={l.line}>{lineMessage(l)}</li>
          ))}
        </ul>
      )}
      {notes.length > 0 && (
        <ul className="inputs-notes" aria-label={`${label} notes`}>
          {notes.map((l) => (
            <li key={l.line}>{lineMessage(l)}</li>
          ))}
        </ul>
      )}
    </div>
  )
}
