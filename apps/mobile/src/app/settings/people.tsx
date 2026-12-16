// Stumme Personen: von ihnen kommen keine Mitteilungen. Der Knopf rechts hebt es auf.
import { router, type Href } from 'expo-router'
import { Pressable } from 'react-native'
import { t } from '@shared/i18n'
import { unmutePerson } from '../../logic/prefs'
import { usePrefs } from '../../lib/push'
import { Avatar } from '../../ui/avatar'
import { Icon, Row, Screen, Section } from '../../ui/list'
import { C } from '../../ui/theme'

export default function PeopleScreen() {
  const { prefs, save } = usePrefs()
  return (
    <Screen>
      <Section footer={t('Gilt in allen Konten. Aus einem Chat stummgeschaltet: für Chats und Anrufe, aus einer Mail: für Mails von dieser Adresse.')}>
        {prefs.mutedPeople.map((p) => (
          <Row
            icon={<Avatar name={p.name || p.id} size={30} />}
            key={p.id}
            right={
              <Pressable accessibilityLabel={t('Wieder benachrichtigen')} hitSlop={10} onPress={() => save(unmutePerson(prefs, p.id))}>
                <Icon color={C.red} name="minus.circle.fill" size={22} />
              </Pressable>
            }
            subtitle={p.id.includes('@') ? p.id : undefined}
            title={p.name || p.id}
          />
        ))}
        <Row icon={<Icon color={C.accent} name="plus.circle.fill" size={22} />} onPress={() => router.push('/settings/add-person' as Href)} tint title={t('Person hinzufügen')} />
      </Section>
    </Screen>
  )
}
