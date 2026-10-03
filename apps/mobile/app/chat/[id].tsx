import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, KeyboardAvoidingView, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useInfiniteQuery, useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { limits } from '@app/config/limits';
import type { ConversationView, MessageView, Page } from '@app/types';
import { showSheet } from '../../src/components/ActionSheet';
import { MessageBubble } from '../../src/components/chat/MessageBubble';
import { MomentOverlay, type BubbleBox } from '../../src/components/reactions/MomentOverlay';
import { useEmotionalMoments } from '../../src/components/reactions/useEmotionalMoments';
import { toast, toastError } from '../../src/components/Toast';
import { Avatar, Body, Button, ErrorView, Icon, IconButton, LoadingView, Screen } from '../../src/components/ui';
import { api, errorMessage } from '../../src/lib/api';
import { flatten, qk, useMe } from '../../src/lib/queries';
import { radius, space, useTheme } from '../../src/theme';

const HEART = '❤️';
const LIST_PADDING = space.md;
/** Height of the time line under the newest bubble. */
const META_HEIGHT = 17;

function clientId(): string {
  return `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

export default function Chat() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { colors } = useTheme();
  const client = useQueryClient();
  const me = useMe();
  const conversation = useQuery({
    queryKey: qk.conversation(id),
    queryFn: () => api.get<ConversationView>(`/conversations/${id}`),
  });
  const messages = useInfiniteQuery({
    queryKey: qk.messages(id),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => api.get<Page<MessageView>>(`/conversations/${id}/messages`, { limit: 30, cursor: pageParam }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval: 4000,
  });
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [width, setWidth] = useState(0);
  const [newestBubble, setNewestBubble] = useState<(BubbleBox & { id: string }) | null>(null);
  const items = useMemo(() => flatten(messages.data), [messages.data]);
  const newest = items[0]?.id;
  const lastRead = useRef<string | undefined>(undefined);
  const { moment, finish } = useEmotionalMoments(messages.data?.pages[0]?.items, me.data?.id);

  // Mark the conversation read whenever a newer message arrives while it is open.
  useEffect(() => {
    if (!newest || newest === lastRead.current || conversation.data?.myStatus !== 'ACTIVE') return;
    lastRead.current = newest;
    void api
      .post(`/conversations/${id}/read`)
      .then(() => {
        void client.invalidateQueries({ queryKey: qk.unreadMessages });
        void client.invalidateQueries({ queryKey: ['conversations'] });
      })
      .catch(() => undefined);
  }, [newest, id, client, conversation.data?.myStatus]);

  const patchMessage = useCallback(
    (messageId: string, update: (m: MessageView) => MessageView) => {
      client.setQueryData<InfiniteData<Page<MessageView>>>(qk.messages(id), (data) =>
        data
          ? { ...data, pages: data.pages.map((p) => ({ ...p, items: p.items.map((m) => (m.id === messageId ? update(m) : m)) })) }
          : data,
      );
    },
    [client, id],
  );

  const toggleHeart = useCallback(
    async (message: MessageView) => {
      const existing = message.reactions.find((r) => r.emoji === HEART);
      const hearted = !!existing?.mine;
      // Optimistic: flip the yellow heart now, settle with the server after.
      patchMessage(message.id, (m) => {
        const rest = m.reactions.filter((r) => r.emoji !== HEART);
        const count = (existing?.count ?? 0) + (hearted ? -1 : 1);
        return { ...m, reactions: count > 0 ? [{ emoji: HEART, count, mine: !hearted }, ...rest] : rest };
      });
      try {
        if (hearted) await api.delete(`/messages/${message.id}/reaction`);
        else await api.put(`/messages/${message.id}/reaction`, { emoji: HEART });
      } catch (err) {
        patchMessage(message.id, () => message);
        toastError('Could not react', err);
      }
    },
    [patchMessage],
  );

  const messageOptions = useCallback(
    (message: MessageView) => {
      const hearted = !!message.reactions.find((r) => r.emoji === HEART)?.mine;
      const mine = message.sender?.id === me.data?.id;
      showSheet(null, [
        ...(message.deleted ? [] : [{ label: hearted ? 'Remove heart' : 'Heart', icon: hearted ? 'heart-dislike-outline' : 'heart-outline', onPress: () => void toggleHeart(message) } as const]),
        ...(mine
          ? []
          : [{ label: 'Report message', icon: 'flag-outline', onPress: () => router.push({ pathname: '/report', params: { type: 'MESSAGE', id: message.id } }) } as const]),
      ]);
    },
    [me.data?.id, toggleHeart],
  );

  // Only the newest bubble is measured: that is where a moment plays.
  const onBubbleLayout = useCallback((messageId: string, w: number, h: number) => {
    setNewestBubble((prev) => (prev && prev.id === messageId && prev.width === w && prev.height === h ? prev : { id: messageId, width: w, height: h }));
  }, []);

  const send = async () => {
    const content = text.trim();
    if (!content) return;
    setSending(true);
    setText('');
    try {
      await api.post<MessageView>(`/conversations/${id}/messages`, { content, clientId: clientId() });
      await messages.refetch();
      void client.invalidateQueries({ queryKey: ['conversations'] });
    } catch (err) {
      setText(content);
      toastError('Message not sent', err);
    } finally {
      setSending(false);
    }
  };

  const respond = async (action: 'accept' | 'decline') => {
    try {
      await api.post(`/conversations/${id}/${action}`);
      void client.invalidateQueries({ queryKey: ['conversations'] });
      void client.invalidateQueries({ queryKey: qk.unreadMessages });
      if (action === 'decline') router.back();
      else void conversation.refetch();
    } catch (err) {
      toastError('Something went wrong', err);
    }
  };

  const c = conversation.data;
  const otherMember = c?.members.find((m) => m.user.id !== me.data?.id);
  const other = otherMember?.user;

  const openMore = () => {
    if (!c) return;
    showSheet(c.title, [
      ...(other
        ? [{ label: 'View profile', icon: 'person-outline', onPress: () => router.push({ pathname: '/user/[username]', params: { username: other.username } }) } as const]
        : []),
      {
        label: c.muted ? 'Unmute notifications' : 'Mute notifications',
        icon: c.muted ? 'notifications-outline' : 'notifications-off-outline',
        onPress: () =>
          void api
            .patch(`/conversations/${id}`, { muted: !c.muted })
            .then(() => {
              void conversation.refetch();
              toast(c.muted ? 'Notifications on' : 'Muted', c.muted ? 'notifications-outline' : 'notifications-off-outline');
            })
            .catch((err: unknown) => toastError('Something went wrong', err)),
      },
      ...(other
        ? [{ label: 'Report', icon: 'flag-outline', onPress: () => router.push({ pathname: '/report', params: { type: 'ACCOUNT', id: other.id } }) } as const]
        : []),
    ]);
  };

  return (
    <Screen>
      <View style={[styles.header, { borderBottomColor: colors.border }]}>
        <IconButton name="chevron-back" label="Back" onPress={() => (router.canGoBack() ? router.back() : router.replace('/chat'))} />
        <Pressable
          style={styles.who}
          disabled={!other}
          onPress={() => other && router.push({ pathname: '/user/[username]', params: { username: other.username } })}
          accessibilityRole="button"
          accessibilityLabel={other ? `${other.displayName}'s profile` : undefined}
        >
          {c ? <Avatar name={c.title} url={c.avatarUrl ?? other?.avatarUrl ?? null} seed={other?.id ?? id} size={38} /> : null}
          <View style={{ flex: 1 }}>
            <Text style={[styles.name, { color: colors.text }]} numberOfLines={1}>
              {c?.title ?? ' '}
            </Text>
            <Text style={{ color: colors.textMuted, fontSize: 12.5 }} numberOfLines={1}>
              {otherMember?.online ? 'Active now' : other ? `@${other.username}` : ''}
            </Text>
          </View>
        </Pressable>
        <IconButton name="ellipsis-horizontal" label="More" onPress={openMore} />
      </View>

      {conversation.isPending || messages.isPending ? (
        <LoadingView />
      ) : conversation.isError ? (
        <ErrorView message={errorMessage(conversation.error)} onRetry={() => void conversation.refetch()} />
      ) : (
        <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
          <View style={{ flex: 1 }} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
            <FlatList
              inverted
              data={items}
              keyExtractor={(m) => m.id}
              renderItem={({ item, index }) => {
                const next = items[index - 1];
                return (
                  <MessageBubble
                    message={item}
                    mine={item.sender?.id === me.data?.id}
                    groupedWithNext={!!next && next.sender?.id === item.sender?.id && next.type !== 'SYSTEM'}
                    onHeart={(m) => void toggleHeart(m)}
                    onOptions={messageOptions}
                    onBubbleLayout={index === 0 ? onBubbleLayout : undefined}
                  />
                );
              }}
              onEndReached={() => {
                if (messages.hasNextPage && !messages.isFetchingNextPage) void messages.fetchNextPage();
              }}
              ListFooterComponent={
                messages.isFetchingNextPage ? (
                  <ActivityIndicator style={{ margin: space.md }} color={colors.text} />
                ) : !messages.hasNextPage && c ? (
                  <View style={styles.intro}>
                    <Avatar name={c.title} url={c.avatarUrl ?? other?.avatarUrl ?? null} seed={other?.id ?? id} size={64} />
                    <Text style={[styles.introName, { color: colors.text }]}>{c.title}</Text>
                    {other ? <Text style={{ color: colors.textMuted }}>@{other.username} · Verified student</Text> : null}
                  </View>
                ) : null
              }
              contentContainerStyle={{ padding: LIST_PADDING }}
              keyboardShouldPersistTaps="handled"
            />
            <MomentOverlay
              moment={moment}
              bubble={moment && newestBubble?.id === moment.messageId ? newestBubble : undefined}
              containerWidth={width}
              sidePadding={LIST_PADDING}
              bottomOffset={LIST_PADDING + META_HEIGHT}
              onDone={finish}
            />
          </View>

          {c?.myStatus === 'REQUEST' ? (
            <View style={[styles.request, { borderTopColor: colors.border }]}>
              <Body muted style={{ textAlign: 'center' }}>
                {c.title} wants to message you. Accept to reply, or decline to remove the request.
              </Body>
              <View style={{ flexDirection: 'row', gap: space.sm }}>
                <Button title="Decline" variant="secondary" style={{ flex: 1 }} onPress={() => void respond('decline')} />
                <Button title="Accept" style={{ flex: 1 }} onPress={() => void respond('accept')} />
              </View>
            </View>
          ) : (
            <View style={[styles.composer, { borderTopColor: colors.border, backgroundColor: colors.bg }]}>
              <View style={[styles.inputWrap, { backgroundColor: colors.surfaceMuted }]}>
                <TextInput
                  value={text}
                  onChangeText={setText}
                  placeholder="Message…"
                  placeholderTextColor={colors.textMuted}
                  selectionColor={colors.text}
                  maxLength={limits.message.maxLength}
                  multiline
                  style={[styles.input, { color: colors.text }]}
                  accessibilityLabel="Message"
                />
              </View>
              <Pressable
                onPress={() => void send()}
                disabled={!text.trim() || sending}
                accessibilityRole="button"
                accessibilityLabel="Send"
                accessibilityState={{ disabled: !text.trim() || sending }}
                style={({ pressed }) => [
                  styles.send,
                  { backgroundColor: text.trim() ? colors.fill : colors.surfaceMuted, opacity: pressed ? 0.75 : 1 },
                ]}
              >
                {sending ? (
                  <ActivityIndicator color={colors.onFill} size="small" />
                ) : (
                  <Icon name="arrow-up" size={20} color={text.trim() ? colors.onFill : colors.textMuted} />
                )}
              </Pressable>
            </View>
          )}
        </KeyboardAvoidingView>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    paddingHorizontal: space.sm,
    minHeight: 58,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  who: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: space.md },
  name: { fontSize: 16, fontWeight: '800' },
  intro: { alignItems: 'center', gap: 4, paddingVertical: space.xxl },
  introName: { fontSize: 18, fontWeight: '800', marginTop: space.sm },
  request: { padding: space.lg, gap: space.md, borderTopWidth: StyleSheet.hairlineWidth },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  inputWrap: { flex: 1, borderRadius: radius.xl, paddingHorizontal: space.lg, minHeight: 44, justifyContent: 'center' },
  input: { maxHeight: 120, paddingVertical: 10, fontSize: 15.5 },
  send: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
});
