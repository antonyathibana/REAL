import { useEffect } from 'react';
import { ActivityIndicator, FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import type { NotificationType, NotificationView } from '@app/types';
import { HeartIcon } from '../src/components/Heart';
import { Avatar, EmptyState, ErrorView, Header, Icon, LoadingView, Screen, type IconName } from '../src/components/ui';
import { api, errorMessage } from '../src/lib/api';
import { timeAgo } from '../src/lib/format';
import { flatten, qk, usePaged } from '../src/lib/queries';
import { space, useTheme } from '../src/theme';

/** Wording matches apps/web/src/app/(app)/notifications/page.tsx. Likes use REAL's yellow heart. */
const KINDS: Partial<Record<NotificationType, { icon: IconName | 'heart'; text: string }>> = {
  LIKE: { icon: 'heart', text: 'liked your post' },
  REACTION: { icon: 'heart', text: 'reacted to your post' },
  COMMENT: { icon: 'chatbubble', text: 'commented on your post' },
  REPLY: { icon: 'chatbubble', text: 'replied to your comment' },
  COMMENT_LIKE: { icon: 'heart', text: 'liked your comment' },
  FOLLOW: { icon: 'person-add', text: 'started following you' },
  FOLLOW_REQUEST: { icon: 'person-add', text: 'asked to follow you' },
  FOLLOW_ACCEPTED: { icon: 'person', text: 'accepted your follow request' },
  MENTION: { icon: 'at', text: 'mentioned you' },
  REPOST: { icon: 'repeat', text: 'reposted your post' },
  QUOTE: { icon: 'chatbox', text: 'quoted your post' },
  MESSAGE: { icon: 'chatbubble-ellipses', text: 'sent you a message' },
};

/** Where a notification leads; mirrors `hrefFor` in the web app. */
function target(n: NotificationView): (() => void) | null {
  const data = n.data as { postId?: string };
  const entityId = n.entityId;
  if (n.entityType === 'POST' && entityId) return () => router.push({ pathname: '/post/[id]', params: { id: entityId } });
  if (n.entityType === 'COMMENT' && data.postId) {
    const postId = data.postId;
    return () => router.push({ pathname: '/post/[id]', params: { id: postId } });
  }
  if (n.entityType === 'CONVERSATION' && entityId) return () => router.push({ pathname: '/chat/[id]', params: { id: entityId } });
  const actor = n.actor;
  if (actor) return () => router.push({ pathname: '/user/[username]', params: { username: actor.username } });
  return null;
}

function Row({ n }: { n: NotificationView }) {
  const { colors } = useTheme();
  const kind = KINDS[n.type];
  const message = kind?.text ?? String((n.data as { message?: string }).message ?? 'New activity');
  const open = target(n);
  const isHeart = kind?.icon === 'heart';
  return (
    <Pressable
      onPress={open ?? undefined}
      disabled={!open}
      accessibilityRole={open ? 'button' : undefined}
      accessibilityLabel={`${n.actor ? `${n.actor.displayName} ` : ''}${message}, ${timeAgo(n.createdAt)}${n.read ? '' : ', new'}`}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.surfaceMuted }]}
    >
      {!n.read ? <View style={[styles.unreadDot, { backgroundColor: colors.text }]} /> : <View style={styles.unreadDot} />}
      {n.actor ? (
        <View>
          <Avatar name={n.actor.displayName} url={n.actor.avatarUrl} seed={n.actor.id} size={46} />
          {kind ? (
            <View style={[styles.kind, { backgroundColor: isHeart ? colors.bg : colors.fill, borderColor: colors.bg }]}>
              {isHeart ? <HeartIcon active size={14} /> : <Icon name={kind.icon as IconName} size={11} color={colors.onFill} />}
            </View>
          ) : null}
        </View>
      ) : (
        <View style={[styles.systemIcon, { backgroundColor: colors.surfaceMuted }]}>
          <Icon name="notifications" size={20} color={colors.text} />
        </View>
      )}
      <Text style={{ flex: 1, color: colors.text, fontSize: 15, lineHeight: 21 }}>
        {n.actor ? <Text style={{ fontWeight: '800' }}>{n.actor.displayName} </Text> : null}
        {message}
        <Text style={{ color: colors.textMuted }}> · {timeAgo(n.createdAt)}</Text>
      </Text>
    </Pressable>
  );
}

export default function Notifications() {
  const { colors } = useTheme();
  const client = useQueryClient();
  const list = usePaged<NotificationView>(qk.notifications, '/notifications', { filter: 'all' });

  // Opening the centre counts as reading it.
  useEffect(() => {
    void api
      .post('/notifications/read-all')
      .then(() => client.setQueryData(qk.unreadNotifications, { unreadCount: 0 }))
      .catch(() => undefined);
  }, [client]);

  return (
    <Screen>
      <Header back title="Notifications" />
      <FlatList
        data={flatten(list.data)}
        keyExtractor={(n) => n.id}
        renderItem={({ item }) => <Row n={item} />}
        ListEmptyComponent={
          list.isPending ? (
            <LoadingView />
          ) : list.isError ? (
            <ErrorView message={errorMessage(list.error)} onRetry={() => void list.refetch()} />
          ) : (
            <EmptyState icon="notifications-outline" title="You're all caught up" body="Likes, comments, follows and mentions show up here." />
          )
        }
        ListFooterComponent={list.isFetchingNextPage ? <ActivityIndicator style={{ margin: space.lg }} color={colors.text} /> : null}
        onEndReached={() => {
          if (list.hasNextPage && !list.isFetchingNextPage) void list.fetchNextPage();
        }}
        refreshControl={
          <RefreshControl
            refreshing={list.isRefetching && !list.isFetchingNextPage}
            onRefresh={() => void list.refetch()}
            tintColor={colors.text}
            colors={[colors.text]}
          />
        }
        contentContainerStyle={{ flexGrow: 1 }}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingRight: space.lg, paddingLeft: space.sm, paddingVertical: space.md },
  unreadDot: { width: 7, height: 7, borderRadius: 4 },
  kind: {
    position: 'absolute',
    right: -4,
    bottom: -4,
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  systemIcon: { width: 46, height: 46, borderRadius: 23, alignItems: 'center', justifyContent: 'center' },
});
