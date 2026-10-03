import { useEffect, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ConversationView, Page, SearchResults, UserListItem } from '@app/types';
import { Avatar, EmptyState, Header, Icon, LoadingView, Screen, VerifiedBadge } from '../src/components/ui';
import { api } from '../src/lib/api';
import { qk, useMe } from '../src/lib/queries';
import { radius, space, useTheme } from '../src/theme';
import { toastError } from '../src/components/Toast';

function useDebounced(value: string, ms = 300): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return debounced;
}

/** Start a chat: search for a classmate, or pick one REAL suggests from your batch, course or department. */
export default function NewChat() {
  const { colors } = useTheme();
  const client = useQueryClient();
  const me = useMe();
  const [text, setText] = useState('');
  const [opening, setOpening] = useState<string | null>(null);
  const q = useDebounced(text.trim());

  const results = useQuery({
    queryKey: ['search-users', q],
    queryFn: ({ signal }) => api.get<SearchResults>('/search', { q, type: 'users', limit: 20 }, signal),
    enabled: q.length > 0,
  });
  const suggestions = useQuery({
    queryKey: qk.suggestions,
    queryFn: () => api.get<UserListItem[] | Page<UserListItem>>('/suggestions/users', { limit: 15 }),
  });

  const people: UserListItem[] = q
    ? (results.data?.users.items ?? [])
    : suggestions.data
      ? Array.isArray(suggestions.data)
        ? suggestions.data
        : suggestions.data.items
      : [];
  const visible = people.filter((p) => p.id !== me.data?.id && !p.relationship?.blocking && !p.relationship?.blockedBy);
  const loading = q ? results.isPending : suggestions.isPending;

  const open = async (person: UserListItem) => {
    setOpening(person.id);
    try {
      const conversation = await api.post<ConversationView>('/conversations', { type: 'DIRECT', userIds: [person.id] });
      void client.invalidateQueries({ queryKey: ['conversations'] });
      router.replace({ pathname: '/chat/[id]', params: { id: conversation.id } });
    } catch (err) {
      toastError('Could not start the chat', err);
    } finally {
      setOpening(null);
    }
  };

  return (
    <Screen>
      <Header back title="New chat" />
      <View style={styles.searchWrap}>
        <View style={[styles.search, { backgroundColor: colors.surfaceMuted }]}>
          <Icon name="search" size={18} color={colors.textMuted} />
          <TextInput
            value={text}
            onChangeText={setText}
            placeholder="Search by name or username"
            placeholderTextColor={colors.textMuted}
            selectionColor={colors.text}
            style={[styles.searchInput, { color: colors.text }]}
            autoCapitalize="none"
            autoCorrect={false}
            autoFocus
            accessibilityLabel="Search people"
          />
        </View>
      </View>
      <FlatList
        data={visible}
        keyExtractor={(p) => p.id}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={
          visible.length ? (
            <Text style={[styles.label, { color: colors.textMuted }]}>{q ? 'People' : 'Suggested classmates'}</Text>
          ) : null
        }
        renderItem={({ item }) => (
          <Pressable
            onPress={() => void open(item)}
            disabled={opening !== null}
            style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.surfaceMuted }]}
            accessibilityRole="button"
            accessibilityLabel={`Message ${item.displayName}`}
          >
            <Avatar name={item.displayName} url={item.avatarUrl} seed={item.id} size={46} />
            <View style={{ flex: 1 }}>
              <View style={styles.nameLine}>
                <Text style={[styles.name, { color: colors.text }]} numberOfLines={1}>
                  {item.displayName}
                </Text>
                {item.badges.identity || item.badges.official ? <VerifiedBadge /> : null}
              </View>
              <Text style={{ color: colors.textMuted, fontSize: 13 }} numberOfLines={1}>
                {item.reason ?? `@${item.username}`}
              </Text>
            </View>
            {opening === item.id ? (
              <ActivityIndicator color={colors.text} />
            ) : (
              <Icon name="chatbubble-outline" size={20} color={colors.textMuted} />
            )}
          </Pressable>
        )}
        ListEmptyComponent={
          loading ? (
            <LoadingView />
          ) : q ? (
            <EmptyState icon="search-outline" title="No one found" body={`Nobody matches "${q}".`} />
          ) : (
            <EmptyState
              icon="people-outline"
              title="Find your classmates"
              body="Search for anyone at your college by name or username."
            />
          )
        }
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  searchWrap: { paddingHorizontal: space.lg, paddingVertical: space.sm },
  search: { flexDirection: 'row', alignItems: 'center', gap: space.sm, borderRadius: radius.pill, paddingHorizontal: space.md },
  searchInput: { flex: 1, height: 44, fontSize: 15 },
  label: { fontSize: 13, fontWeight: '700', paddingHorizontal: space.lg, paddingTop: space.md, paddingBottom: space.xs },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.lg, paddingVertical: space.md },
  nameLine: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  name: { fontSize: 15, fontWeight: '700', flexShrink: 1 },
});
