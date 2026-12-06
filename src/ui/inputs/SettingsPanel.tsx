import { useId, type ReactNode } from 'react'
import type { PartialCutLevel, ScoreWeights, Settings, SheetPriority, SortChoice } from '../../types'
import { lenToMm, mmToLen } from '../../units'
import { swallowEnter } from './keys'
import { NumberField } from './NumberField'
import './inputs.css'

export interface SettingsPanelProps {
  settings: Settings
  onChange(s: Settings): void
}

const SORTS: { value: SortChoice; label: string }[] = [
  { value: 'all', label: 'Try all' },
  { value: 'area', label: 'Area, largest first' },
  { value: 'longest-side', label: 'Longest side first' },
  { value: 'perimeter', label: 'Perimeter, largest first' },
  { value: 'width-height', label: 'Width, then height' },
  { value: 'height-width', label: 'Height, then width' },
  { value: 'quantity', label: 'Quantity, most first' },
  { value: 'input', label: 'Input order' },
]

const PRIORITIES: { value: SheetPriority; label: string }[] = [
  { value: 'smallest-first', label: 'Smallest first' },
  { value: 'largest-first', label: 'Largest first' },
  { value: 'listed', label: 'Order listed' },
]

const PARTIAL: { value: PartialCutLevel; label: string }[] = [
  { value: 'off', label: 'Off (straight cuts only)' },
  { value: 'stop', label: 'Stop cuts' },
  { value: 'any', label: 'Any (CNC)' },
]

const WEIGHTS: { key: keyof ScoreWeights; label: string }[] = [
  { key: 'utilization', label: 'Utilization' },
  { key: 'sheetsUsed', label: 'Sheets used' },
  { key: 'cutCount', label: 'Cut count' },
  { key: 'grouping', label: 'Grouping' },
  { key: 'offcutQuality', label: 'Offcut quality' },
  { key: 'offcutPosition', label: 'Offcut position' },
  { key: 'stopCut', label: 'Stop cut' },
  { key: 'plungeCut', label: 'Plunge cut' },
]

/** Largest accepted value of mm fields, by field. */
const MAX_KERF_MM = 100
const MAX_TRIM_MM = 1000
const MAX_THICKNESS_MM = 1000
const MAX_LENGTH_MM = 10000

function Select<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: T
  options: { value: T; label: string }[]
  onChange(v: T): void
}) {
  const id = useId()
  return (
    <div className="inputs-row">
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value as T)} onKeyDown={swallowEnter}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  )
}

function Check({
  label,
  checked,
  onChange,
}: {
  label: string
  checked: boolean
  onChange(v: boolean): void
}) {
  const id = useId()
  return (
    <div className="inputs-row">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        onKeyDown={swallowEnter}
      />
    </div>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="inputs-section">
      <legend>{title}</legend>
      {children}
    </fieldset>
  )
}

export function SettingsPanel({ settings: s, onChange }: SettingsPanelProps) {
  const set = <K extends keyof Settings>(key: K, value: Settings[K]) => onChange({ ...s, [key]: value })
  const mmField = (
    key: 'kerf' | 'edgeTrim' | 'minStopCut',
    label: string,
    max: number,
    exclusiveMin = false,
  ) => (
    <NumberField
      label={label}
      unit="mm"
      value={lenToMm(s[key])}
      max={max}
      exclusiveMin={exclusiveMin}
      onChange={(v) => v !== null && set(key, mmToLen(v))}
    />
  )

  return (
    <div className="inputs-panel inputs-settings">
      <Section title="Material">
        <div className="inputs-row">
          <span>Units</span>
          <span className="inputs-fixed">mm (fixed)</span>
        </div>
        {mmField('kerf', 'Kerf (blade width)', MAX_KERF_MM)}
        {mmField('edgeTrim', 'Edge trim', MAX_TRIM_MM)}
        <NumberField
          label="Sheet thickness (optional)"
          unit="mm"
          optional
          exclusiveMin
          max={MAX_THICKNESS_MM}
          value={s.thickness === null ? null : lenToMm(s.thickness)}
          onChange={(v) => set('thickness', v === null ? null : mmToLen(v))}
        />
        <Check label="Allow rotation" checked={s.allowRotation} onChange={(v) => set('allowRotation', v)} />
      </Section>

      <Section title="Solver">
        <Select
          label="Sheet priority"
          value={s.sheetPriority}
          options={PRIORITIES}
          onChange={(v) => set('sheetPriority', v)}
        />
        <Select label="Sort method" value={s.sort} options={SORTS} onChange={(v) => set('sort', v)} />
        <Select
          label="Options shown"
          value={String(s.optionsShown)}
          options={['1', '2', '3', '4', '5', '6'].map((v) => ({ value: v, label: v }))}
          onChange={(v) => set('optionsShown', Number(v))}
        />
        <Select
          label="Partial cuts"
          value={s.partialCuts}
          options={PARTIAL}
          onChange={(v) => set('partialCuts', v)}
        />
        {s.partialCuts !== 'off' && mmField('minStopCut', 'Minimum stop cut', MAX_LENGTH_MM, true)}
        <div className="inputs-row">
          <span>Minimum offcut</span>
          <span className="inputs-pair">
            <NumberField
              label="Minimum offcut width"
              className="inputs-bare"
              value={lenToMm(s.minOffcut.w)}
              max={MAX_LENGTH_MM}
              onChange={(v) => v !== null && set('minOffcut', { ...s.minOffcut, w: mmToLen(v) })}
            />
            <span aria-hidden="true">×</span>
            <NumberField
              label="Minimum offcut height"
              className="inputs-bare"
              unit="mm"
              value={lenToMm(s.minOffcut.h)}
              max={MAX_LENGTH_MM}
              onChange={(v) => v !== null && set('minOffcut', { ...s.minOffcut, h: mmToLen(v) })}
            />
          </span>
        </div>
      </Section>

      <details className="inputs-advanced">
        <summary>Advanced</summary>
        <Check
          label="Block grouping pass"
          checked={s.blockGrouping}
          onChange={(v) => set('blockGrouping', v)}
        />
        <NumberField
          label="Improvement time"
          unit="ms"
          integer
          max={60000}
          value={s.improveMs}
          onChange={(v) => v !== null && set('improveMs', v)}
        />
        <div className="inputs-subhead">Score weights</div>
        {WEIGHTS.map((w) => (
          <NumberField
            key={w.key}
            label={`${w.label} weight`}
            max={100}
            value={s.weights[w.key]}
            onChange={(v) => v !== null && set('weights', { ...s.weights, [w.key]: v })}
          />
        ))}
      </details>
    </div>
  )
}
