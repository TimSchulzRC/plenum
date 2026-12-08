import type { ChangeEvent } from 'react'

// Schalter wie in macOS: native Checkbox mit role="switch" (Leertaste, Fokus und Bildschirmleser wie
// gewohnt), gezeichnet in styles.css (.switch). Gleiche Props wie der Fluent-Switch, den er ersetzt.
export function Switch({
  checked,
  disabled,
  label,
  onChange,
  'aria-label': ariaLabel
}: {
  checked: boolean
  disabled?: boolean
  label?: string
  onChange: (e: ChangeEvent<HTMLInputElement>, data: { checked: boolean }) => void
  'aria-label'?: string
}): JSX.Element {
  return (
    <label className={`switch ${disabled ? 'disabled' : ''}`}>
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} aria-label={ariaLabel} onChange={(e) => onChange(e, { checked: e.currentTarget.checked })} />
      {label && <span>{label}</span>}
    </label>
  )
}
