// Stumme Chats: Nachrichten kommen an, nur ohne Mitteilung
import { Pressable } from 'react-native'
import { t } from '@shared/i18n'
import { accountName } from '../../logic/accounts'
import { unmuteConversation } from '../../logic/prefs'
import { useAccounts } from '../../lib/accounts'
import { usePrefs } from '../../lib/push'
import { Empty, Icon, Row, Screen, Section } from '../../ui/list'
import { C } from '../../ui/theme'

export default function MutedChatsScreen() {
  const { prefs, save } = usePrefs()
  const { byKey } = useAccounts()
  if (!prefs.mutedConversations.length) {
    return (
      <Screen>
        <Empty symbol="bell.slash" text={t('Halte einen Chat in der Liste gedrückt und wähle „Chat stummschalten“.')} title={t('Keine stummen Chats')} />
      </Screen>
    )
  }
  return (
    <Screen>
      <Section>
        {prefs.mutedConversations.map((c) => {
          const a = byKey(c.account)
          return (
            <Row
              icon={<Icon color={C.secondary} name="bubble.left.and.bubble.right.fill" />}
              key={`${c.account}|${c.id}`}
              right={
                <Pressable accessibilityLabel={t('Mitteilungen wieder an')} hitSlop={10} onPress={() => save(unmuteConversation(prefs, c.account, c.id))}>
                  <Icon color={C.red} name="minus.circle.fill" size={22} />
                </Pressable>
              }
              subtitle={a ? accountName(a) : undefined}
              title={c.title || t('Chat')}
            />
          )
        })}
      </Section>
    </Screen>
  )
}
