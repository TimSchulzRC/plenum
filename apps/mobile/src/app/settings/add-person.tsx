// Person stummschalten: suchen in den Chats aller Konten, ein Tipp fügt sie hinzu
import { router, Stack } from 'expo-router'
import { useMemo, useState } from 'react'
import { t } from '@shared/i18n'
import { isPersonMuted, mutePerson } from '../../logic/prefs'
import { searchPeople } from '../../logic/search'
import { useChatsData } from '../../lib/chats-data'
import { usePrefs } from '../../lib/push'
import { Avatar } from '../../ui/avatar'
import { Empty, Icon, Row, Screen, Section } from '../../ui/list'
import { C } from '../../ui/theme'

export default function AddPersonScreen() {
  const [query, setQuery] = useState('')
  const chats = useChatsData()
  const { prefs, save } = usePrefs()
  const hits = useMemo(() => (query.trim().length >= 2 ? searchPeople(chats.items.map((i) => ({ account: i.account, data: i.data })), query, 30) : []), [query, chats.items])
  return (
    <Screen>
      <Stack.SearchBar autoFocus hideWhenScrolling={false} onChangeText={(e) => setQuery(e.nativeEvent.text)} placeholder={t('Name')} />
      {hits.length ? (
        <Section>
          {hits.map((h) => {
            const muted = isPersonMuted(prefs, h.mri)
            return (
              <Row
                icon={<Avatar account={h.account} mri={h.mri} name={h.name} size={30} />}
                key={`${h.account}|${h.mri}`}
                onPress={() => {
                  if (!muted) save(mutePerson(prefs, h.mri, h.name))
                  router.back()
                }}
                right={muted ? <Icon color={C.secondary} name="bell.slash.fill" size={16} /> : undefined}
                title={h.name}
              />
            )
          })}
        </Section>
      ) : (
        <Empty symbol="person.crop.circle.badge.questionmark" text={query.trim().length >= 2 ? t('Niemand aus deinen Chats heißt so.') : t('Tippe einen Namen aus deinen Chats.')} title={t('Person suchen')} />
      )}
    </Screen>
  )
}
