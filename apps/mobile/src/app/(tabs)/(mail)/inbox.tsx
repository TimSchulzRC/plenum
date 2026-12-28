// Mail: alle Posteingänge zusammen oder ein Ordner eines Kontos. Rechts oben die Postfächer und „Neue
// E-Mail“, unten lädt die Liste weitere Seiten nach.
import { router, Stack } from 'expo-router'
import { useMemo, useState } from 'react'
import { ActivityIndicator, FlatList, RefreshControl, StyleSheet, View } from 'react-native'
import type { SFSymbol } from 'sf-symbols-typescript'
import { t } from '@shared/i18n'
import type { MailFolder, MailFolderKind } from '@shared/types'
import { accountName } from '../../../logic/accounts'
import { searchMail } from '../../../logic/search'
import { useMailbox, useMailData } from '../../../lib/mail-data'
import { Empty } from '../../../ui/list'
import { composePath, mailSeparator, MailRow } from '../../../ui/mail'
import { StatusBanner } from '../../../ui/status'
import { SettingsButton } from '../../../ui/tab'
import { C } from '../../../ui/theme'

const FOLDER_ICON: Record<MailFolderKind, SFSymbol> = {
  inbox: 'tray',
  drafts: 'doc',
  sentitems: 'paperplane',
  archive: 'archivebox',
  deleteditems: 'trash',
  junkemail: 'xmark.bin'
}
const FOLDER_ORDER: MailFolderKind[] = ['inbox', 'drafts', 'sentitems', 'archive', 'junkemail', 'deleteditems']

// Bekannte Ordner oben in fester Reihenfolge, dann die übrigen nach Name
function sortFolders(list: MailFolder[]): MailFolder[] {
  const rank = (f: MailFolder) => (f.kind ? FOLDER_ORDER.indexOf(f.kind) : 99)
  return [...list].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
}

export default function InboxScreen() {
  const [box, setBox] = useMailbox()
  const data = useMailData(box)
  const [query, setQuery] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const multi = data.accounts.length > 1
  const colors = useMemo(() => new Map(data.accounts.map((a) => [a.key, a.color])), [data.accounts])
  const items = useMemo(() => (query.trim() ? searchMail(data.items, query, 500) : data.items), [data.items, query])

  const refresh = async () => {
    setRefreshing(true)
    await data.refresh()
    setRefreshing(false)
  }

  const title = box ? box.name : multi ? t('Alle Posteingänge') : t('Posteingang')
  const empty = !data.accounts.length ? (
    <Empty symbol="envelope" text={t('Sobald Plenum auf einem Gerät mit einem Postfach angemeldet ist, erscheinen hier die Mails.')} title={t('Kein Postfach')} />
  ) : query.trim() ? (
    <Empty symbol="magnifyingglass" text={t('Nichts gefunden für „{query}“.', { query: query.trim() })} title={t('Keine Treffer')} />
  ) : data.loading ? (
    <ActivityIndicator style={styles.loading} />
  ) : (
    <Empty symbol="tray" title={t('Keine E-Mails')} />
  )

  return (
    <>
      <Stack.Screen options={{ title }} />
      <SettingsButton />
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Menu accessibilityLabel={t('Postfächer')} icon="tray.2" title={t('Postfächer')}>
          <Stack.Toolbar.MenuAction icon="tray.2" isOn={!box} onPress={() => setBox(null)}>
            {multi ? t('Alle Posteingänge') : t('Posteingang')}
          </Stack.Toolbar.MenuAction>
          {data.accounts.map((a) => {
            const folders = sortFolders(data.folders.find((f) => f.account === a.key)?.data ?? [])
            return (
              <Stack.Toolbar.Menu key={a.key} title={accountName(a)}>
                {folders.map((f) => (
                  <Stack.Toolbar.MenuAction
                    icon={f.kind ? FOLDER_ICON[f.kind] : 'folder'}
                    isOn={box?.account === a.key && box.folderId === f.id}
                    key={f.id}
                    onPress={() => setBox({ account: a.key, folderId: f.id, name: f.name })}
                    subtitle={f.unread ? String(f.unread) : undefined}
                  >
                    {f.name}
                  </Stack.Toolbar.MenuAction>
                ))}
              </Stack.Toolbar.Menu>
            )
          })}
        </Stack.Toolbar.Menu>
        <Stack.Toolbar.Button accessibilityLabel={t('Neue E-Mail')} disabled={!data.accounts.length} icon="square.and.pencil" onPress={() => router.push(composePath('new', box?.account))} />
      </Stack.Toolbar>
      <Stack.SearchBar hideWhenScrolling onCancelButtonPress={() => setQuery('')} onChangeText={(e) => setQuery(e.nativeEvent.text)} placeholder={t('Mails durchsuchen')} />
      <FlatList
        contentInsetAdjustmentBehavior="automatic"
        data={items}
        initialNumToRender={12}
        ItemSeparatorComponent={() => <View style={mailSeparator.line} />}
        keyboardDismissMode="on-drag"
        keyExtractor={(m) => `${m.account}|${m.item.id}`}
        ListEmptyComponent={empty}
        ListFooterComponent={data.loadingMore ? <ActivityIndicator style={styles.more} /> : undefined}
        ListHeaderComponent={<StatusBanner accounts={data.accounts} at={data.at} errors={data.errors} reachable={data.reachable || !data.accounts.length} />}
        onEndReached={() => {
          if (data.hasMore && !query.trim()) void data.more()
        }}
        onEndReachedThreshold={0.5}
        refreshControl={<RefreshControl onRefresh={refresh} refreshing={refreshing} />}
        renderItem={({ item }) => <MailRow account={item.account} accountColor={multi && !box ? colors.get(item.account) : undefined} mail={item.item} />}
        style={styles.list}
      />
    </>
  )
}

const styles = StyleSheet.create({
  list: { flex: 1, backgroundColor: C.plain },
  loading: { paddingVertical: 80 },
  more: { paddingVertical: 20 }
})
