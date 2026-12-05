import { useEffect, useRef, useState, type JSX } from 'react'
import { Avatar, Tooltip } from '@fluentui/react-components'
import { Call24Filled, CallEnd24Filled, Video24Filled } from '@fluentui/react-icons'
import type { IncomingCall } from '@shared/types'
import { t } from '@shared/i18n'
import { api, onEvent } from '../api'
import { avatarUrl } from '../lib/media'
import './call.css'

// Klingelton: zwei kurze Dreiklänge, dann Pause, bis der Anruf angenommen, abgelehnt oder vorbei ist.
// WebAudio statt einer Tondatei, damit das Paket keine Audiodatei braucht.
function useRingtone(active: boolean): void {
  useEffect(() => {
    if (!active) return
    const ctx = new AudioContext()
    const master = ctx.createGain()
    master.gain.value = 0.18
    master.connect(ctx.destination)
    const chime = (at: number) => {
      ;[659.25, 830.61, 987.77].forEach((f, i) => {
        const o = ctx.createOscillator()
        const g = ctx.createGain()
        o.type = 'sine'
        o.frequency.value = f
        const start = at + i * 0.14
        g.gain.setValueAtTime(0, start)
        g.gain.linearRampToValueAtTime(1, start + 0.02)
        g.gain.exponentialRampToValueAtTime(0.001, start + 0.6)
        o.connect(g).connect(master)
        o.start(start)
        o.stop(start + 0.65)
      })
    }
    const ring = () => {
      const now = ctx.currentTime + 0.05
      chime(now)
      chime(now + 0.75)
    }
    ring()
    const iv = setInterval(ring, 3500)
    return () => {
      clearInterval(iv)
      void ctx.close()
    }
  }, [active])
}

// Kleines Fenster oben rechts für eingehende Anrufe.
export default function IncomingApp(): JSX.Element {
  const [call, setCall] = useState<IncomingCall | null>(null)
  const seen = useRef(false)
  useRingtone(!!call)

  useEffect(() => {
    const off = onEvent('incoming-call', (c) => {
      setCall(c)
      if (c) seen.current = true
      else if (seen.current) void api.closeWindow()
    })
    // Das Fenster lädt erst nach der Meldung: aktuellen Anruf einmal abfragen
    void api.getIncomingCall().then((c) => {
      if (c) {
        seen.current = true
        setCall(c)
      } else void api.closeWindow()
    })
    return off
  }, [])

  const answer = (mode: 'video' | 'audio' | 'decline') => {
    if (!call) return
    void api.answerIncoming(call, mode)
    void api.closeWindow()
  }

  if (!call) {
    return (
      <div className="cw-incoming">
        <div className="cw-incoming-card placeholder">
          <span className="cw-muted">{t('Eingehender Anruf …')}</span>
        </div>
      </div>
    )
  }

  const src = call.callerMri ? avatarUrl(call.accountId, call.callerMri, call.callerName) : undefined
  return (
    <div className="cw-incoming">
      <div className="cw-incoming-card">
        <div className="cw-incoming-info">
          <div className="cw-ring">
            <Avatar name={call.callerName} image={src ? { src } : undefined} size={56} color="colorful" />
          </div>
          <div className="cw-incoming-text">
            <div className="cw-incoming-name">{call.callerName}</div>
            <div className="cw-incoming-sub">{call.isVideo ? t('Eingehender Videoanruf') : t('Eingehender Anruf')}</div>
            {call.detail && call.detail !== call.callerName && <div className="cw-incoming-detail">{call.detail}</div>}
          </div>
        </div>
        <div className="cw-incoming-actions">
          <Tooltip content={t('Mit Video annehmen')} relationship="label" withArrow>
            <button className="cw-answer accept" onClick={() => answer('video')}>
              <Video24Filled />
            </button>
          </Tooltip>
          <Tooltip content={t('Mit Audio annehmen')} relationship="label" withArrow>
            <button className="cw-answer accept" onClick={() => answer('audio')}>
              <Call24Filled />
            </button>
          </Tooltip>
          <Tooltip content={t('Ablehnen')} relationship="label" withArrow>
            <button className="cw-answer decline" onClick={() => answer('decline')}>
              <CallEnd24Filled />
            </button>
          </Tooltip>
        </div>
      </div>
    </div>
  )
}
