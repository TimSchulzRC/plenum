import { useEffect, useState, type JSX, type KeyboardEvent } from 'react'
import { Menu, MenuDivider, MenuGroup, MenuGroupHeader, MenuItemCheckbox, MenuItemRadio, MenuList, MenuPopover, MenuTrigger, MenuItem, Slider, Spinner } from '@fluentui/react-components'
import { Add20Regular, Checkmark16Filled, ChevronDown16Regular, Dismiss20Regular, Prohibited24Regular, BlurRegular, ImageEdit20Regular, Speaker020Regular, Speaker220Regular } from '@fluentui/react-icons'
import type { BackgroundList, CallDevices } from '@shared/types'
import { msg, t } from '@shared/i18n'
import { api } from '../api'

// Seitenleiste mit den Hintergrundeffekten aus Teams
export function EffectsPanel({ onClose }: { onClose: () => void }): JSX.Element {
  const [list, setList] = useState<BackgroundList | null>(null)
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState<string | null>(null)

  const load = async () => {
    try {
      const l = await api.getBackgrounds()
      setList(l)
      setError(l.error)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  useEffect(() => {
    void load()
    return () => void api.closeBackgrounds()
  }, [])

  const choose = async (id: string) => {
    setBusy(id)
    try {
      await api.setBackground(id)
      setList((l) => (l ? { ...l, items: l.items.map((i) => ({ ...i, selected: i.id === id })) } : l))
      setTimeout(() => void load(), 1200)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  const upload = async () => {
    setBusy('upload')
    try {
      const l = await api.addBackground()
      if (l) setList(l)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  return (
    <aside className="cw-panel cw-effects">
      <div className="cw-panel-head">
        <h2>{t('Hintergrundeffekte')}</h2>
        <button className="cw-icon-btn" onClick={onClose} aria-label={t('Schließen')}>
          <Dismiss20Regular />
        </button>
      </div>
      <div className="cw-panel-body">
        {!list && !error && (
          <div style={{ display: 'flex', justifyContent: 'center', padding: 30 }}>
            <Spinner size="small" />
          </div>
        )}
        {error && <p className="cw-muted">{error}</p>}
        {list && (
          <>
            {list.canUpload && (
              <button className="cw-add-bg" onClick={() => void upload()} disabled={busy === 'upload'}>
                {busy === 'upload' ? <Spinner size="tiny" /> : <Add20Regular />}
                <span>{t('Eigenes Bild hinzufügen')}</span>
              </button>
            )}
            <div className="cw-bg-grid">
              {list.items.map((b) => (
                <button key={b.id} className={`cw-bg${b.selected ? ' selected' : ''}`} title={b.label} onClick={() => void choose(b.id)} disabled={!!busy}>
                  {b.thumbnail ? (
                    <img src={b.thumbnail} alt="" draggable={false} />
                  ) : (
                    <span className="cw-bg-icon">{b.kind === 'none' ? <Prohibited24Regular /> : b.kind === 'blur' ? <BlurRegular fontSize={24} /> : <ImageEdit20Regular />}</span>
                  )}
                  <span className="cw-bg-label">{b.label}</span>
                  {b.selected && (
                    <span className="cw-bg-check">
                      <Checkmark16Filled />
                    </span>
                  )}
                  {busy === b.id && (
                    <span className="cw-bg-busy">
                      <Spinner size="tiny" />
                    </span>
                  )}
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </aside>
  )
}

const LABELS = { video: msg('Videooptionen'), mic: msg('Mikrofonoptionen'), speaker: msg('Lautsprecheroptionen') }

// Tab schließt ein Fluent-Menü. Zwischen Regler und Geräteliste soll es stattdessen wechseln.
function tabTo(e: KeyboardEvent<HTMLElement>, back: boolean, selector: string): void {
  if (e.key !== 'Tab' || e.shiftKey !== back) return
  const target = e.currentTarget.closest('.fui-MenuPopover')?.querySelector<HTMLElement>(selector)
  if (!target) return
  e.preventDefault()
  e.stopPropagation()
  target.focus()
}

// Lautstärke des Anrufs, schickt jede Änderung sofort, damit man sie beim Ziehen hört
function VolumeSlider({ volume }: { volume: number }): JSX.Element {
  const [value, setValue] = useState(volume)
  useEffect(() => setValue(volume), [volume])
  return (
    <div className="cw-volume" onKeyDown={(e) => tabTo(e, false, '[role="menuitemradio"]')}>
      <span className="cw-volume-head">{t('Lautstärke')}</span>
      <div className="cw-volume-row">
        {value === 0 ? <Speaker020Regular /> : <Speaker220Regular />}
        <Slider
          className="cw-volume-slider"
          min={0}
          max={100}
          step={5}
          value={value}
          aria-label={t('Lautstärke')}
          aria-valuetext={`${value} %`}
          onChange={(_e, d) => {
            setValue(d.value)
            void api.setCallSound({ volume: d.value })
          }}
        />
        <span className="cw-volume-value">{value} %</span>
      </div>
    </div>
  )
}

// Pfeil neben Kamera, Mikrofon bzw. Ton mit Geräteauswahl wie in Teams
export function DeviceChevron({ kind, onEffects, volume, disabled }: { kind: 'video' | 'mic' | 'speaker'; onEffects?: () => void; volume?: number; disabled?: boolean }): JSX.Element {
  const [devices, setDevices] = useState<CallDevices | null>(null)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!open) return
    setDevices(null)
    void api
      .getCallDevices()
      .then(setDevices)
      .catch(() => setDevices({ cameras: [], mics: [], speakers: [] }))
  }, [open])

  const select = (k: 'camera' | 'mic' | 'speaker' | 'noise', id: string) => {
    void api.setCallDevice(k, id).then(() => setOpen(false))
  }

  const checked: Record<string, string[]> = {}
  if (devices) {
    checked.camera = devices.cameras.filter((d) => d.selected).map((d) => d.id)
    checked.mic = devices.mics.filter((d) => d.selected).map((d) => d.id)
    checked.speaker = devices.speakers.filter((d) => d.selected).map((d) => d.id)
    checked.noise = devices.noiseSuppression ? ['on'] : []
  }

  return (
    <Menu open={open} onOpenChange={(_e, d) => setOpen(d.open)} checkedValues={checked} positioning="below-end">
      <MenuTrigger disableButtonEnhancement>
        <button className="cw-chevron" disabled={disabled} aria-label={t(LABELS[kind])}>
          <ChevronDown16Regular />
        </button>
      </MenuTrigger>
      <MenuPopover style={{ minWidth: 300 }}>
        {kind === 'speaker' && volume !== undefined && <VolumeSlider volume={volume} />}
        <MenuList onKeyDown={kind === 'speaker' ? (e) => tabTo(e, true, '.cw-volume-slider input') : undefined}>
          {!devices && (
            <div style={{ padding: 16, display: 'flex', justifyContent: 'center' }}>
              <Spinner size="tiny" />
            </div>
          )}
          {devices && kind === 'video' && (
            <>
              <MenuGroup>
                <MenuGroupHeader>{t('Kamera')}</MenuGroupHeader>
                {devices.cameras.length === 0 && <MenuItem disabled>{t('Keine Kamera gefunden')}</MenuItem>}
                {devices.cameras.map((c) => (
                  <MenuItemRadio key={c.id} name="camera" value={c.id} onClick={() => select('camera', c.id)}>
                    {c.label}
                  </MenuItemRadio>
                ))}
              </MenuGroup>
              {onEffects && (
                <>
                  <MenuDivider />
                  <MenuItem icon={<ImageEdit20Regular />} onClick={onEffects}>
                    {t('Hintergrundeffekte …')}
                  </MenuItem>
                </>
              )}
            </>
          )}
          {devices && kind === 'speaker' && (
            <MenuGroup>
              <MenuGroupHeader>{t('Lautsprecher')}</MenuGroupHeader>
              {devices.speakers.length === 0 && <MenuItem disabled>{t('Kein Lautsprecher gefunden')}</MenuItem>}
              {devices.speakers.map((c) => (
                <MenuItemRadio key={c.id} name="speaker" value={c.id} onClick={() => select('speaker', c.id)}>
                  {c.label}
                </MenuItemRadio>
              ))}
            </MenuGroup>
          )}
          {devices && kind === 'mic' && (
            <>
              <MenuGroup>
                <MenuGroupHeader>{t('Mikrofon')}</MenuGroupHeader>
                {devices.mics.length === 0 && <MenuItem disabled>{t('Kein Mikrofon gefunden')}</MenuItem>}
                {devices.mics.map((c) => (
                  <MenuItemRadio key={c.id} name="mic" value={c.id} onClick={() => select('mic', c.id)}>
                    {c.label}
                  </MenuItemRadio>
                ))}
              </MenuGroup>
              {devices.noiseSuppression !== undefined && (
                <>
                  <MenuDivider />
                  <MenuItemCheckbox name="noise" value="on" onClick={() => select('noise', 'toggle')}>
                    {t('Rauschunterdrückung')}
                  </MenuItemCheckbox>
                </>
              )}
            </>
          )}
        </MenuList>
      </MenuPopover>
    </Menu>
  )
}
