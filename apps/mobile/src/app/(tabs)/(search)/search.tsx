// Suche über alles, was die App kennt: Personen (aus den Chats und, nach kurzer Pause, aus dem Verzeichnis
// der Konten), Chats, Mails und Termine. Ein Tipp öffnet den Treffer im Stapel der Suche.
import { router, Stack, type Href } from 'expo-router'
import { useEffect, useMemo, useState } from 'react'
import { ActivityIndicator, SectionList, StyleSheet, Text, View } from 'react-native'
import { t } from '@shared/i18n'
import type { CalendarEvent, Person } from '@shared/types'
import { eventTimeRange, shortDate } from '../../../logic/format'
import { matches, searchChats, searchMail, searchPeople } from '../../../logic/search'
import { chatPath, eventPath } from '../../../logic/routes'
import { useChatsData } from '../../../lib/chats-data'
import { useMailData } from '../../../lib/mail-data'
import { phone } from '../../../lib/phone'
import { usePrefs } from '../../../lib/push'
import { useCollectCached } from '../../../lib/use-phone'
import { Avatar } from '../../../ui/avatar'
import { ChatListRow } from '../../../ui/chats'
import { Empty, Row } from '../../../ui/list'
import { MailRow } from '../../../ui/mail'
import { C, GUTTER } from '../../../ui/theme'

type Hit =
  | { kind: 'person'; key: string; account: string; name: string; mri?: string; address?: string; chatId?: string; detail?: string }
  | { kind: 'chat'; key: string; row: ReturnType<typeof useChatsData>['rows'][number] }
  | { kind: 'mail'; key: string; account: string; mail: ReturnType<typeof useMailData>['items'][number]['item'] }
  | { kind: 'event'; key: string; account: string; event: CalendarEvent }

export default function SearchScreen() {
  const [query, setQuery] = useState('')
  const q = query.trim()
  const chats = useChatsData()
  const mail = useMailData(null)
  const { prefs, save } = usePrefs()
  const remote = useRemotePeople(chats.accounts.filter((a) => a.reachable).map((a) => a.key), q)
  const events = useCollectCached('calendar', (list, args) => (q.length >= 2 ? list.filter((e) => matches(e.subject, q)).map((event) => ({ account: args.account, event })) : []), [q])

  const sections = useMemo(() => {
    if (q.length < 2) return []
    const people: Hit[] = []
    const seen = new Set<string>()
    for (const p of searchPeople(chats.items.map((i) => ({ account: i.account, data: i.data })), q, 8)) {
      seen.add(p.name.toLowerCase())
      people.push({ kind: 'person', key: `p:${p.account}|${p.mri}`, account: p.account, name: p.name, mri: p.mri, chatId: p.chatId })
    }
    for (const { account, person } of remote) {
      if (seen.has(person.displayName.toLowerCase())) continue
      seen.add(person.displayName.toLowerCase())
      const address = person.email || person.upn
      people.push({ kind: 'person', key: `r:${account}|${person.mri}`, account, name: person.displayName, mri: person.mri, address, detail: [person.jobTitle, person.department].filter(Boolean).join(' · ') || address })
    }
    const chatHits: Hit[] = searchChats(chats.rows, q, 12).map((row) => ({ kind: 'chat', key: `c:${row.account}|${row.chat.id}`, row }))
    const mailHits: Hit[] = searchMail(mail.items, q, 20).map((m) => ({ kind: 'mail', key: `m:${m.account}|${m.item.id}`, account: m.account, mail: m.item }))
    const seenEvents = new Set<string>()
    const eventHits: Hit[] = events
      .filter((e) => {
        const k = `${e.account}|${e.event.id}`
        if (seenEvents.has(k)) return false
        seenEvents.add(k)
        return true
      })
      .sort((a, b) => Math.abs(a.event.start - Date.now()) - Math.abs(b.event.start - Date.now()))
      .slice(0, 10)
      .map((e) => ({ kind: 'event', key: `e:${e.account}|${e.event.id}`, account: e.account, event: e.event }))
    return [
      { title: t('Personen'), data: people.slice(0, 10) },
      { title: t('Chats'), data: chatHits },
      { title: t('Termine'), data: eventHits },
      { title: t('Mails'), data: mailHits }
    ].filter((s) => s.data.length)
  }, [q, chats.items, chats.rows, mail.items, remote, events])

  const renderItem = ({ item }: { item: Hit }) => {
    switch (item.kind) {
      case 'person':
        return (
          <View style={styles.inset}>
            <Row
              chevron
              icon={<Avatar account={item.account} mri={item.mri} name={item.name} size={34} />}
              onPress={() => {
                if (item.chatId) router.push(chatPath(item.account, item.chatId, 'search') as Href)
                else if (item.address) router.push(`/compose?kind=new&account=${encodeURIComponent(item.account)}&to=${encodeURIComponent(item.address)}` as Href)
              }}
              subtitle={item.chatId ? t('Chat öffnen') : item.detail}
              title={item.name}
            />
          </View>
        )
      case 'chat':
        return <ChatListRow prefs={prefs} row={item.row} savePrefs={save} swipe={false} />
      case 'mail':
        return <MailRow account={item.account} mail={item.mail} swipe={false} />
      case 'event':
        return (
          <View style={styles.inset}>
            <Row
              chevron
              icon={<View style={styles.eventDot} />}
              onPress={() => router.push(eventPath(item.account, item.event.id, 'search') as Href)}
              subtitle={`${shortDate(item.event.start)} · ${eventTimeRange(item.event.start, item.event.end, item.event.isAllDay)}`}
              title={item.event.subject || t('(Kein Betreff)')}
            />
          </View>
        )
    }
  }

  return (
    <>
      <Stack.Screen options={{ title: t('Suche') }} />
      <Stack.SearchBar
        autoCapitalize="none"
        hideWhenScrolling={false}
        onCancelButtonPress={() => setQuery('')}
        onChangeText={(e) => setQuery(e.nativeEvent.text)}
        placeholder={t('Personen, Chats, Mails, Termine')}
      />
      <SectionList
        contentInsetAdjustmentBehavior="automatic"
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        keyExtractor={(h) => h.key}
        ListEmptyComponent={
          q.length < 2 ? (
            <Empty symbol="magnifyingglass" text={t('Suche nach Personen, Chats, Mails und Terminen aus allen Konten.')} title={t('Suche')} />
          ) : remote.length === 0 && chats.loading ? (
            <ActivityIndicator style={styles.loading} />
          ) : (
            <Empty symbol="magnifyingglass" text={t('Nichts gefunden für „{query}“.', { query: q })} title={t('Keine Treffer')} />
          )
        }
        renderItem={renderItem}
        renderSectionHeader={({ section }) => <Text style={styles.header}>{section.title}</Text>}
        sections={sections}
        stickySectionHeadersEnabled={false}
        style={styles.list}
      />
    </>
  )
}

// Verzeichnis der Konten (Methode searchPeople), mit kurzer Pause nach dem Tippen
function useRemotePeople(accounts: string[], q: string): { account: string; person: Person }[] {
  const [hits, setHits] = useState<{ query: string; list: { account: string; person: Person }[] }>({ query: '', list: [] })
  const key = accounts.join()
  useEffect(() => {
    if (q.length < 2 || !accounts.length) return
    const timer = setTimeout(() => {
      void Promise.all(
        accounts.map((account) =>
          phone('searchPeople', { account, query: q })
            .then((people) => people.map((person) => ({ account, person })))
            .catch(() => [])
        )
      ).then((lists) => setHits({ query: q, list: lists.flat() }))
    }, 350)
    return () => clearTimeout(timer)
  }, [q, key])
  return hits.query === q ? hits.list : []
}

const styles = StyleSheet.create({
  list: { flex: 1, backgroundColor: C.plain },
  header: { backgroundColor: C.plain, color: C.label, fontSize: 20, fontWeight: '700', paddingBottom: 6, paddingHorizontal: GUTTER, paddingTop: 18 },
  inset: { backgroundColor: C.plain },
  eventDot: { backgroundColor: C.red, borderRadius: 5, height: 10, width: 10 },
  loading: { paddingVertical: 80 }
})
