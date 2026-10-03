import { useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, RefreshControl, StyleSheet, Text, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import type { ConversationView } from '@app/types';
import { Avatar, Button, CountBadge, EmptyState, ErrorView, Icon, IconButton, LoadingView, Screen, Segmented } from '../../src/components/ui';
import { api, errorMessage } from '../../src/lib/api';
import { timeAgo } from '../../src/lib/format';
import { flatten, qk, useMe, usePaged } from '../../src/lib/queries';
import { detectReaction } from '../../src/lib/reactions';
import { radius, space, type, useTheme } from '../../src/theme';

type Folder = 'inbox' | 'requests';

function ConversationRow({ conversation, myId }: { conversation: ConversationView; myId: string }) {
  const { colors } = useTheme();
  const otherMember = conversation.members.find((m) => m.user.id !== myId);
  const other = otherMember?.user;
  const last = conversation.lastMessage;
  const unread = conversation.unreadCount > 0;
  const mine = last?.sender?.id === myId;
  const preview = last
    ? last.deleted
      ? 'Message deleted'
      : `${mine ? 'You: ' : ''}${last.content || (last.media.length ? 'Sent an attachment' : '')}`
    : 'Say hello';
  const moment = last && !last.deleted ? detectReaction(last.content) : null;

  return (
    <Pressable
      onPress={() => router.push({ pathname: '/chat/[id]', params: { id: conversation.id } })}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.surfaceMuted }]}
      accessibilityRole="button"
      accessibilityLabel={`${conversation.title}. ${preview}${unread ? `. ${conversation.unreadCount} unread` : ''}`}
    >
      <View>
        <Avatar name={conversation.title} url={conversation.avatarUrl ?? other?.avatarUrl ?? null} seed={other?.id ?? conversation.id} size={54} />
        {otherMember?.online ? <View style={[styles.online, { backgroundColor: colors.text, borderColor: colors.bg }]} /> : null}
      </View>
      <View style={{ flex: 1, gap: 3 }}>
        <View style={styles.line}>
          <Text style={[styles.title, { color: colors.text, fontWeight: unread ? '800' : '700' }]} numberOfLines={1}>
            {conversation.title}
          </Text>
          {conversation.muted ? <Icon name="notifications-off-outline" size={14} color={colors.textMuted} /> : null}
          {conversation.lastMessageAt ? (
            <Text style={{ color: unread ? colors.text : colors.textMuted, fontSize: 12, fontWeight: unread ? '700' : '400' }}>
              {timeAgo(conversation.lastMessageAt)}
            </Text>
          ) : null}
        </View>
        <View style={styles.line}>
          {moment ? <Icon name={moment.reaction.glyph} size={13} color={colors.heart} /> : null}
          <Text
            style={{ color: unread ? colors.text : colors.textMuted, fontSize: 14, flex: 1, fontWeight: unread ? '600' : '400' }}
            numberOfLines={1}
          >
            {preview}
          </Text>
          {unread ? <CountBadge count={conversation.unreadCount} /> : null}
        </View>
      </View>
    </Pressable>
  );
}

export default function Chat() {
  const { colors } = useTheme();
  const me = useMe();
  const [folder, setFolder] = useState<Folder>('inbox');
  const [query, setQuery] = useState('');
  const list = usePaged<ConversationView>(qk.conversations(folder), '/conversations', { filter: folder });
  const counts = useQuery({
    queryKey: qk.unreadMessages,
    queryFn: () => api.get<{ unread: number; requests: number }>('/conversations/unread-count'),
    refetchInterval: 30_000,
  });
  const myId = me.data?.id ?? '';

  const conversations = useMemo(() => {
    const all = flatten(list.data);
    const q = query.trim().toLowerCase();
    if (!q) return all;
    return all.filter(
      (c) =>
        c.title.toLowerCase().includes(q) ||
        c.members.some((m) => m.user.id !== myId && (m.user.username.includes(q) || m.user.displayName.toLowerCase().includes(q))),
    );
  }, [list.data, query, myId]);

  return (
    <Screen>
      <View style={styles.top}>
        <Text style={[type.display, { color: colors.text }]} accessibilityRole="header">
          Chat
        </Text>
        <IconButton name="create-outline" label="New chat" onPress={() => router.push('/new-chat')} />
      </View>
      <View style={styles.searchWrap}>
        <View style={[styles.search, { backgroundColor: colors.surfaceMuted }]}>
          <Icon name="search" size={18} color={colors.textMuted} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search chats"
            placeholderTextColor={colors.textMuted}
            selectionColor={colors.text}
            style={[styles.searchInput, { color: colors.text }]}
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityLabel="Search chats"
          />
        </View>
      </View>
      <Segmented
        value={folder}
        onChange={setFolder}
        options={[
          { value: 'inbox', label: 'Chats', badge: counts.data?.unread },
          { value: 'requests', label: 'Requests', badge: counts.data?.requests },
        ]}
      />
      <FlatList
        data={conversations}
        keyExtractor={(c) => c.id}
        renderItem={({ item }) => <ConversationRow conversation={item} myId={myId} />}
        ListHeaderComponent={
          conversations.length > 0 && !query ? (
            <Text style={[styles.label, { color: colors.textMuted }]}>{folder === 'inbox' ? 'Recent' : 'Waiting for you'}</Text>
          ) : null
        }
        ListEmptyComponent={
          list.isPending ? (
            <LoadingView />
          ) : list.isError ? (
            <ErrorView message={errorMessage(list.error)} onRetry={() => void list.refetch()} />
          ) : query ? (
            <EmptyState icon="search-outline" title="No chats match" body={`Nothing for "${query}".`} />
          ) : folder === 'inbox' ? (
            <EmptyState
              icon="chatbubble-ellipses-outline"
              title="Start a conversation"
              body="Message a classmate from your course, department or batch."
              action={<Button title="New chat" icon="create-outline" small onPress={() => router.push('/new-chat')} />}
            />
          ) : (
            <EmptyState icon="mail-unread-outline" title="No message requests" body="Messages from people you don't follow wait here until you accept." />
          )
        }
        ListFooterComponent={list.isFetchingNextPage ? <ActivityIndicator style={{ margin: space.lg }} color={colors.text} /> : null}
        onEndReached={() => {
          if (list.hasNextPage && !list.isFetchingNextPage) void list.fetchNextPage();
        }}
        refreshControl={
          <RefreshControl
            refreshing={list.isRefetching && !list.isFetchingNextPage}
            onRefresh={() => {
              void list.refetch();
              void counts.refetch();
            }}
            tintColor={colors.text}
            colors={[colors.text]}
          />
        }
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ flexGrow: 1, paddingBottom: space.xl }}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: space.lg, paddingTop: space.sm },
  searchWrap: { paddingHorizontal: space.lg, paddingVertical: space.sm },
  search: { flexDirection: 'row', alignItems: 'center', gap: space.sm, borderRadius: radius.pill, paddingHorizontal: space.md },
  searchInput: { flex: 1, height: 42, fontSize: 15 },
  label: { fontSize: 13, fontWeight: '700', paddingHorizontal: space.lg, paddingTop: space.md, paddingBottom: space.xs },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.lg, paddingVertical: 10 },
  online: { position: 'absolute', right: 1, bottom: 1, width: 14, height: 14, borderRadius: 7, borderWidth: 2.5 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  title: { fontSize: 16, flex: 1 },
});
