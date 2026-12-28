// Chats aller Konten in einer Liste, neueste oben. Oben filtern nach Name, rechts nach Konto.
import { Stack } from 'expo-router'
import { useMemo, useState } from 'react'
import { FlatList, RefreshControl, StyleSheet, View } from 'react-native'
import { t } from '@shared/i18n'
import { accountName } from '../../../logic/accounts'
import { searchChats } from '../../../logic/search'
import { useAccountFilter } from '../../../lib/accounts'
import { useChatsData } from '../../../lib/chats-data'
import { usePrefs } from '../../../lib/push'
import { ChatListRow, separatorStyle } from '../../../ui/chats'
import { Empty } from '../../../ui/list'
import { StatusBanner } from '../../../ui/status'
import { SettingsButton } from '../../../ui/tab'
import { C } from '../../../ui/theme'

export default function ChatsScreen() {
  const data = useChatsData({ poll: 30_000 })
  const { prefs, save } = usePrefs()
  const [filter, setFilter] = useAccountFilter('chats')
  const [query, setQuery] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const multi = data.accounts.length > 1
  const active = filter && data.accounts.some((a) => a.key === filter) ? filter : null

  const rows = useMemo(() => {
    const inAccount = active ? data.rows.filter((r) => r.account === active) : data.rows
    return query.trim() ? searchChats(inAccount, query, 200) : inAccount
  }, [data.rows, active, query])
  const colors = useMemo(() => new Map(data.accounts.map((a) => [a.key, a.color])), [data.accounts])

  const refresh = async () => {
    setRefreshing(true)
    await data.refresh()
    setRefreshing(false)
  }

  const empty = !data.accounts.length ? (
    <Empty symbol="bubble.left.and.bubble.right" text={t('Sobald Plenum auf einem Gerät mit einem Teams-Konto angemeldet ist, erscheinen hier die Chats.')} title={t('Keine Chats')} />
  ) : query.trim() ? (
    <Empty symbol="magnifyingglass" text={t('Nichts gefunden für „{query}“.', { query: query.trim() })} title={t('Keine Treffer')} />
  ) : data.loading ? undefined : (
    <Empty symbol="bubble.left.and.bubble.right" title={t('Keine Chats')} />
  )

  return (
    <>
      <Stack.Screen options={{ title: t('Chats') }} />
      <SettingsButton />
      {multi ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Menu accessibilityLabel={t('Konto')} icon={active ? 'line.3.horizontal.decrease.circle.fill' : 'line.3.horizontal.decrease.circle'} title={t('Konto')}>
            <Stack.Toolbar.MenuAction icon="tray.2" isOn={!active} onPress={() => setFilter(null)}>
              {t('Alle Konten')}
            </Stack.Toolbar.MenuAction>
            {data.accounts.map((a) => (
              <Stack.Toolbar.MenuAction isOn={active === a.key} key={a.key} onPress={() => setFilter(a.key)} subtitle={a.label}>
                {accountName(a)}
              </Stack.Toolbar.MenuAction>
            ))}
          </Stack.Toolbar.Menu>
        </Stack.Toolbar>
      ) : null}
      <Stack.SearchBar hideWhenScrolling onChangeText={(e) => setQuery(e.nativeEvent.text)} onCancelButtonPress={() => setQuery('')} placeholder={t('Chats durchsuchen')} />
      <FlatList
        contentInsetAdjustmentBehavior="automatic"
        data={rows}
        initialNumToRender={14}
        ItemSeparatorComponent={() => <View style={separatorStyle.line} />}
        keyboardDismissMode="on-drag"
        keyExtractor={(r) => `${r.account}|${r.chat.id}`}
        ListEmptyComponent={empty}
        ListHeaderComponent={<StatusBanner accounts={data.accounts} at={data.at} errors={data.errors} reachable={data.reachable || !data.accounts.length} />}
        refreshControl={<RefreshControl onRefresh={refresh} refreshing={refreshing} />}
        renderItem={({ item }) => <ChatListRow accountColor={multi && !active ? colors.get(item.account) : undefined} prefs={prefs} row={item} savePrefs={save} />}
        style={styles.list}
      />
    </>
  )
}

const styles = StyleSheet.create({
  list: { flex: 1, backgroundColor: C.plain }
})
