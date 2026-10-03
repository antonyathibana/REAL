import { useCallback, useState } from 'react';
import { ActivityIndicator, FlatList, KeyboardAvoidingView, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useLocalSearchParams, router } from 'expo-router';
import { useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { limits } from '@app/config/limits';
import type { CommentView, Page, PostView } from '@app/types';
import { confirmSheet, showSheet } from '../../src/components/ActionSheet';
import { HeartButton } from '../../src/components/Heart';
import { PostCard } from '../../src/components/PostCard';
import { RichText } from '../../src/components/RichText';
import { toast, toastError } from '../../src/components/Toast';
import { Avatar, ErrorView, Header, Icon, LoadingView, Screen } from '../../src/components/ui';
import { api, errorMessage } from '../../src/lib/api';
import { timeAgo } from '../../src/lib/format';
import { flatten, qk, updatePostEverywhere, useMe, usePaged } from '../../src/lib/queries';
import { radius, space, useTheme } from '../../src/theme';

function CommentRow({
  comment,
  onLike,
  onOptions,
}: {
  comment: CommentView;
  onLike: (comment: CommentView) => void;
  onOptions: (comment: CommentView) => void;
}) {
  const { colors } = useTheme();
  const open = () => router.push({ pathname: '/user/[username]', params: { username: comment.author.username } });
  return (
    <Pressable
      onLongPress={() => onOptions(comment)}
      delayLongPress={320}
      style={[styles.comment, { borderBottomColor: colors.border }]}
      accessibilityActions={[{ name: 'options', label: 'More options' }]}
      onAccessibilityAction={() => onOptions(comment)}
    >
      <Pressable onPress={open} accessibilityRole="link" accessibilityLabel={`${comment.author.displayName}'s profile`}>
        <Avatar name={comment.author.displayName} url={comment.author.avatarUrl} seed={comment.author.id} size={36} />
      </Pressable>
      <View style={{ flex: 1, gap: 3 }}>
        <View style={styles.commentHead}>
          <Text style={[styles.commentName, { color: colors.text }]} numberOfLines={1} onPress={open}>
            {comment.author.displayName}
          </Text>
          <Text style={{ color: colors.textMuted, fontSize: 12 }}>
            {timeAgo(comment.createdAt)}
            {comment.editedAt ? ' · edited' : ''}
          </Text>
        </View>
        <RichText text={comment.content} style={{ fontSize: 14.5, lineHeight: 20 }} />
        {comment.replyCount > 0 ? (
          <Text style={{ color: colors.textMuted, fontSize: 12, fontWeight: '600' }}>
            {comment.replyCount} {comment.replyCount === 1 ? 'reply' : 'replies'}
          </Text>
        ) : null}
      </View>
      <View style={styles.commentHeart}>
        <HeartButton
          active={comment.viewer.liked}
          count={comment.likeCount}
          size={16}
          label={comment.viewer.liked ? 'Unlike comment' : 'Like comment'}
          onPress={() => onLike(comment)}
        />
      </View>
    </Pressable>
  );
}

export default function PostScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { colors } = useTheme();
  const client = useQueryClient();
  const me = useMe();
  const post = useQuery({ queryKey: qk.post(id), queryFn: () => api.get<PostView>(`/posts/${id}`) });
  const comments = usePaged<CommentView>(qk.comments(id), `/posts/${id}/comments`);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);

  const patchComment = useCallback(
    (commentId: string, update: (c: CommentView) => CommentView) =>
      client.setQueryData<InfiniteData<Page<CommentView>>>(qk.comments(id), (data) =>
        data ? { ...data, pages: data.pages.map((p) => ({ ...p, items: p.items.map((c) => (c.id === commentId ? update(c) : c)) })) } : data,
      ),
    [client, id],
  );

  const like = useCallback(
    async (comment: CommentView) => {
      const liked = !comment.viewer.liked;
      patchComment(comment.id, (c) => ({
        ...c,
        likeCount: Math.max(0, c.likeCount + (liked ? 1 : -1)),
        viewer: { ...c.viewer, liked },
      }));
      try {
        if (liked) await api.post(`/comments/${comment.id}/like`);
        else await api.delete(`/comments/${comment.id}/like`);
      } catch (err) {
        patchComment(comment.id, () => comment);
        toastError('Something went wrong', err);
      }
    },
    [patchComment],
  );

  const remove = useCallback(
    async (comment: CommentView) => {
      try {
        await api.delete(`/comments/${comment.id}`);
        updatePostEverywhere(client, id, (p) => ({ ...p, counts: { ...p.counts, comments: Math.max(0, p.counts.comments - 1) } }));
        await comments.refetch();
        toast('Comment deleted', 'trash-outline');
      } catch (err) {
        toastError('Could not delete', err);
      }
    },
    [client, id, comments],
  );

  const options = useCallback(
    (comment: CommentView) =>
      showSheet(null, [
        { label: comment.viewer.liked ? 'Unlike' : 'Like', icon: comment.viewer.liked ? 'heart-dislike-outline' : 'heart-outline', onPress: () => void like(comment) },
        ...(comment.viewer.canDelete
          ? [
              {
                label: 'Delete comment',
                icon: 'trash-outline',
                destructive: true,
                onPress: () =>
                  confirmSheet({
                    title: 'Delete this comment?',
                    message: 'This cannot be undone.',
                    confirmLabel: 'Delete comment',
                    icon: 'trash-outline',
                    onConfirm: () => void remove(comment),
                  }),
              } as const,
            ]
          : []),
        ...(comment.viewer.isAuthor
          ? []
          : [{ label: 'Report comment', icon: 'flag-outline', onPress: () => router.push({ pathname: '/report', params: { type: 'COMMENT', id: comment.id } }) } as const]),
      ]),
    [like, remove],
  );

  const send = async () => {
    const content = text.trim();
    if (!content) return;
    setSending(true);
    try {
      await api.post<CommentView>(`/posts/${id}/comments`, { content });
      setText('');
      updatePostEverywhere(client, id, (p) => ({ ...p, counts: { ...p.counts, comments: p.counts.comments + 1 } }));
      await comments.refetch();
    } catch (err) {
      toastError('Comment not posted', err);
    } finally {
      setSending(false);
    }
  };

  return (
    <Screen>
      <Header back title="Post" />
      {post.isPending ? (
        <LoadingView />
      ) : post.isError ? (
        <ErrorView message={errorMessage(post.error)} onRetry={() => void post.refetch()} />
      ) : (
        <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
          <FlatList
            data={flatten(comments.data)}
            keyExtractor={(c) => c.id}
            renderItem={({ item }) => <CommentRow comment={item} onLike={(c) => void like(c)} onOptions={options} />}
            ListHeaderComponent={
              <View>
                <PostCard post={post.data} detail />
                {post.data.counts.comments > 0 ? (
                  <Text style={[styles.count, { color: colors.text }]}>
                    {post.data.counts.comments} {post.data.counts.comments === 1 ? 'comment' : 'comments'}
                  </Text>
                ) : null}
              </View>
            }
            ListEmptyComponent={
              comments.isPending ? (
                <ActivityIndicator style={{ margin: space.xl }} color={colors.text} />
              ) : (
                <Text style={[styles.noComments, { color: colors.textMuted }]}>
                  {post.data.commentsDisabled ? 'Comments are turned off for this post.' : 'No comments yet. Start the conversation.'}
                </Text>
              )
            }
            onEndReached={() => {
              if (comments.hasNextPage && !comments.isFetchingNextPage) void comments.fetchNextPage();
            }}
            keyboardShouldPersistTaps="handled"
          />
          {post.data.commentsDisabled ? null : (
            <View style={[styles.composer, { borderTopColor: colors.border, backgroundColor: colors.bg }]}>
              {me.data ? <Avatar name={me.data.displayName} url={me.data.avatarUrl} seed={me.data.id} size={34} /> : null}
              <View style={[styles.inputWrap, { backgroundColor: colors.surfaceMuted }]}>
                <TextInput
                  value={text}
                  onChangeText={setText}
                  placeholder="Add a comment…"
                  placeholderTextColor={colors.textMuted}
                  selectionColor={colors.text}
                  maxLength={limits.comment.maxLength}
                  multiline
                  style={[styles.input, { color: colors.text }]}
                  accessibilityLabel="Comment"
                />
              </View>
              <Pressable
                onPress={() => void send()}
                disabled={!text.trim() || sending}
                accessibilityRole="button"
                accessibilityLabel="Post comment"
                style={[styles.send, { backgroundColor: text.trim() ? colors.fill : colors.surfaceMuted }]}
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
  count: { fontSize: 15, fontWeight: '800', paddingHorizontal: space.lg, paddingTop: space.lg, paddingBottom: space.xs },
  comment: {
    flexDirection: 'row',
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  commentHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  commentName: { fontSize: 14, fontWeight: '800', flexShrink: 1 },
  commentHeart: { alignItems: 'center', justifyContent: 'flex-start', paddingTop: 2 },
  noComments: { textAlign: 'center', padding: space.xl, fontSize: 14 },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  inputWrap: { flex: 1, borderRadius: radius.xl, paddingHorizontal: space.lg, minHeight: 40, justifyContent: 'center' },
  input: { maxHeight: 120, paddingVertical: 9, fontSize: 15 },
  send: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
});
