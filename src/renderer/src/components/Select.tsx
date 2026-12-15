import { Dropdown, Option } from '@fluentui/react-components'
import { useId, type CSSProperties } from 'react'
import { useOrbisDesign } from '../theme'

export type SelectOption = { value: string; label: string; disabled?: boolean }

type Props = {
  value: string
  options: SelectOption[]
  onChange: (value: string) => void
  // Steht da, wenn der Wert in options fehlt, etwa aus einer anderen Version oder ein abgezogenes Gerät
  fallbackLabel?: string
  disabled?: boolean
  size?: 'small' | 'medium'
  className?: string
  style?: CSSProperties
  'aria-label'?: string
}

// Auswahl aus einer Liste von Texten. Im neuen Design ein echtes <select>: Auf dem Mac öffnet Chromium
// dafür ein natives Menü, unter Linux zeichnet es die Liste selbst. Das geschlossene Feld sieht aus wie
// ein Popup-Knopf unter macOS (controls.css). Im alten Design bleibt es das Dropdown von Fluent.
// Für Einträge mit Bildern oder Farben (Konto-Auswahl) weiter Fluents Dropdown nehmen.
export function Select({ value, options, onChange, fallbackLabel, disabled, size = 'medium', className, style, 'aria-label': label }: Props): JSX.Element {
  const orbis = useOrbisDesign()
  const known = options.some((o) => o.value === value)
  const all = known ? options : [...options, { value, label: fallbackLabel ?? value }]
  const current = all.find((o) => o.value === value)?.label ?? ''
  if (!orbis)
    return (
      <Dropdown
        aria-label={label}
        className={className}
        style={style}
        size={size}
        disabled={disabled}
        value={current}
        selectedOptions={[value]}
        onOptionSelect={(_e, d) => d.optionValue !== undefined && d.optionValue !== value && onChange(d.optionValue)}
      >
        {all.map((o) => (
          <Option key={o.value} value={o.value} disabled={o.disabled}>
            {o.label}
          </Option>
        ))}
      </Dropdown>
    )
  return (
    <span className={['o-select', size === 'small' && 'o-small', className].filter(Boolean).join(' ')} style={style}>
      <select aria-label={label} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
        {all.map((o) => (
          <option key={o.value} value={o.value} disabled={o.disabled}>
            {o.label}
          </option>
        ))}
      </select>
      <span className="o-knob" aria-hidden />
    </span>
  )
}

type SegmentedProps<T extends string> = {
  value: T
  options: { value: T; label: string }[]
  onChange: (value: T) => void
  disabled?: boolean
  'aria-label': string
}

// Wenige feste Wahlen nebeneinander wie das Segment-Steuerelement unter macOS. Darunter liegen
// Radioknöpfe, so gehen Pfeiltasten und Bedienungshilfen wie bei jeder Radiogruppe.
export function Segmented<T extends string>({ value, options, onChange, disabled, 'aria-label': label }: SegmentedProps<T>): JSX.Element {
  const name = useId()
  return (
    <div className="o-seg" role="radiogroup" aria-label={label} aria-disabled={disabled || undefined}>
      {options.map((o) => (
        <label key={o.value} className="o-seg-item">
          <input type="radio" name={name} value={o.value} checked={o.value === value} disabled={disabled} onChange={() => onChange(o.value)} />
          <span>{o.label}</span>
        </label>
      ))}
    </div>
  )
}
