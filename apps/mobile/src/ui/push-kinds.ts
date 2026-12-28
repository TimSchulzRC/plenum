// Namen und Symbole der Mitteilungsarten für die Einstellungen
import type { SFSymbol } from 'sf-symbols-typescript'
import { t } from '@shared/i18n'
import type { PushKind } from '@shared/phone/push'

export const KIND_INFO: Record<PushKind, { label: () => string; icon: SFSymbol; color: string }> = {
  chat: { label: () => t('Chats'), icon: 'bubble.left.fill', color: '#5e5ce6' },
  channel: { label: () => t('Kanäle'), icon: 'number', color: '#5856d6' },
  activity: { label: () => t('Erwähnungen und Antworten'), icon: 'at', color: '#ff3b30' },
  mail: { label: () => t('Mails'), icon: 'envelope.fill', color: '#007aff' },
  meeting: { label: () => t('Besprechungen'), icon: 'calendar', color: '#ff9500' },
  call: { label: () => t('Anrufe'), icon: 'phone.fill', color: '#34c759' }
}
