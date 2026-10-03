import { memo } from 'react';
import { Pressable, Share, StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { router } from 'expo-router';
import type { MediaView, PollView, PostView } from '@app/types';
import { api } from '../lib/api';
import { mediaUrl } from '../lib/config';
import { compactCount, timeAgo } from '../lib/format';
import { usePostActions } from '../lib/queries';
import { radius, space, useTheme } from '../theme';
import { confirmSheet, showSheet } from './ActionSheet';
import { HeartButton } from './Heart';
import { RichText } from './RichText';
import { toast, toastError } from './Toast';
import { Avatar, Icon, VerifiedBadge, type IconName } from './ui';

function MediaGrid({ media }: { media: MediaView[] }) {
  const { colors } = useTheme();
  const shown = media.slice(0, 4);
  if (shown.length === 0) return null;
  const single = shown.length === 1;
  const first = shown[0];
  const aspect = single && first.width && first.height ? Math.min(Math.max(first.width / first.height, 0.8), 1.9) : 1.5;
  return (
    <View style={[styles.media, { aspectRatio: aspect, backgroundColor: colors.surfaceMuted, borderColor: colors.border }]}>
      {shown.map((item) => {
        const uri = mediaUrl(item.kind === 'VIDEO' ? (item.posterUrl ?? item.thumbUrl) : (item.url ?? item.thumbUrl));
        const cell = single ? styles.cellFull : shown.length === 2 ? styles.cellHalf : styles.cellQuarter;
        return (
          <View key={item.id} style={[cell, styles.cell]}>
            {uri ? (
              <Image
                source={{ uri }}
                style={StyleSheet.absoluteFill}
                contentFit="cover"
                transition={150}
                accessibilityLabel={item.altText ?? 'Photo'}
              />
            ) : (
              <View style={[StyleSheet.absoluteFill, styles.centre]}>
                <Icon name="image-outline" color={colors.textMuted} />
              </View>
            )}
            {item.kind === 'VIDEO' ? (
              <View style={[StyleSheet.absoluteFill, styles.centre]}>
                <View style={[styles.play, { backgroundColor: colors.fill }]}>
                  <Icon name="play" color={colors.onFill} size={18} />
                </View>
              </View>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

function Poll({ post, poll }: { post: PostView; poll: PollView }) {
  const { colors } = useTheme();
  const { vote } = usePostActions();
  const showResults = poll.closed || poll.votedOptionId !== null || post.viewer.isAuthor;
  const total = Math.max(poll.totalVotes, 1);
  const leading = Math.max(...poll.options.map((o) => o.voteCount));
  return (
    <View style={styles.poll}>
      {poll.options.map((option) => {
        const share = Math.round((option.voteCount / total) * 100);
        const mine = poll.votedOptionId === option.id;
        const top = showResults && option.voteCount === leading && leading > 0;
        return (
          <Pressable
            key={option.id}
            disabled={showResults || vote.isPending}
            onPress={() =>
              vote.mutate(
                { post, optionId: option.id },
                { onSuccess: () => toast('Vote counted'), onError: (err) => toastError('Vote not counted', err) },
              )
            }
            accessibilityRole="button"
            accessibilityLabel={showResults ? `${option.text}, ${share} percent${mine ? ', your vote' : ''}` : `Vote for ${option.text}`}
            style={({ pressed }) => [
              styles.pollOption,
              { borderColor: mine ? colors.text : colors.border, borderWidth: mine ? 1.5 : 1 },
              pressed && { backgroundColor: colors.surfaceMuted },
            ]}
          >
            {showResults ? (
              <View style={[StyleSheet.absoluteFill, { width: `${share}%`, backgroundColor: colors.selected }]} />
            ) : null}
            <View style={styles.pollLabel}>
              {mine ? <Icon name="checkmark-circle" size={16} color={colors.text} /> : null}
              <Text style={[styles.pollText, { color: colors.text, fontWeight: top ? '800' : '600' }]} numberOfLines={2}>
                {option.text}
              </Text>
            </View>
            {showResults ? <Text style={[styles.pollText, { color: colors.text }]}>{share}%</Text> : null}
          </Pressable>
        );
      })}
      <Text style={[styles.meta, { color: colors.textMuted }]}>
        {compactCount(poll.totalVotes)} {poll.totalVotes === 1 ? 'vote' : 'votes'} · {poll.closed ? 'Final results' : 'Open'}
      </Text>
    </View>
  );
}

function Action({ icon, label, count, onPress }: { icon: IconName; label: string; count?: number | null; onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityLabel={count ? `${label}, ${count}` : label}
      style={({ pressed }) => [styles.action, pressed && { opacity: 0.55 }]}
    >
      <Icon name={icon} size={20} color={colors.textMuted} />
      {count ? <Text style={[styles.actionCount, { color: colors.textMuted }]}>{compactCount(count)}</Text> : null}
    </Pressable>
  );
}

async function share(post: PostView) {
  try {
    const { url } = await api.post<{ url: string }>(`/posts/${post.id}/share`);
    await Share.share({ message: `${post.author.displayName} on REAL: ${url}`, url });
  } catch (err) {
    toastError('Could not share', err);
  }
}

export const PostCard = memo(function PostCard({ post, detail = false }: { post: PostView; detail?: boolean }) {
  const { colors } = useTheme();
  const { toggleLike, toggleBookmark, remove } = usePostActions();
  const author = post.author;
  const openPost = () => router.push({ pathname: '/post/[id]', params: { id: post.id } });
  const openAuthor = () => router.push({ pathname: '/user/[username]', params: { username: author.username } });

  const more = () =>
    showSheet(
      post.viewer.isAuthor ? 'Your post' : `Post by ${author.displayName}`,
      post.viewer.isAuthor
        ? [
            {
              label: 'Delete post',
              icon: 'trash-outline',
              destructive: true,
              onPress: () =>
                confirmSheet({
                  title: 'Delete this post?',
                  message: 'This cannot be undone.',
                  confirmLabel: 'Delete post',
                  icon: 'trash-outline',
                  onConfirm: () =>
                    remove.mutate(post, {
                      onSuccess: () => {
                        toast('Post deleted', 'trash-outline');
                        if (detail) router.back();
                      },
                      onError: (err) => toastError('Could not delete', err),
                    }),
                }),
            },
          ]
        : [
            { label: 'View profile', icon: 'person-outline', onPress: openAuthor },
            { label: 'Report post', icon: 'flag-outline', onPress: () => router.push({ pathname: '/report', params: { type: 'POST', id: post.id } }) },
          ],
    );

  return (
    <Pressable
      onPress={detail ? undefined : openPost}
      disabled={detail}
      style={[styles.card, { borderBottomColor: colors.border, backgroundColor: colors.bg }]}
      accessibilityHint={detail ? undefined : 'Opens the post and its comments'}
    >
      {post.repostedBy ? (
        <View style={styles.context}>
          <Icon name="repeat" size={14} color={colors.textMuted} />
          <Text style={[styles.meta, { color: colors.textMuted }]}>{post.repostedBy.displayName} reposted</Text>
        </View>
      ) : null}
      <View style={styles.row}>
        <Pressable onPress={openAuthor} accessibilityRole="link" accessibilityLabel={`${author.displayName}'s profile`}>
          <Avatar name={author.displayName} url={author.avatarUrl} seed={author.id} size={44} />
        </Pressable>
        <View style={styles.main}>
          <View style={styles.authorLine}>
            <Text style={[styles.name, { color: colors.text }]} numberOfLines={1} onPress={openAuthor}>
              {author.displayName}
            </Text>
            {author.badges.identity || author.badges.official ? <VerifiedBadge size={14} /> : null}
            <Text style={[styles.meta, { color: colors.textMuted, flexShrink: 1 }]} numberOfLines={1}>
              @{author.username} · {timeAgo(post.createdAt)}
              {post.editedAt ? ' · edited' : ''}
            </Text>
            <Pressable onPress={more} hitSlop={10} accessibilityRole="button" accessibilityLabel="More options" style={styles.more}>
              <Icon name="ellipsis-horizontal" size={18} color={colors.textMuted} />
            </Pressable>
          </View>

          {post.status === 'HELD' ? (
            <View style={styles.held}>
              <Icon name="eye-off-outline" size={14} color={colors.textMuted} />
              <Text style={[styles.meta, { color: colors.textMuted }]}>Held for review: only you can see this.</Text>
            </View>
          ) : null}
          {post.content ? <RichText text={post.content} style={detail ? { fontSize: 17, lineHeight: 24 } : undefined} /> : null}
          <MediaGrid media={post.media} />
          {post.poll ? <Poll post={post} poll={post.poll} /> : null}
          {post.quoted ? (
            <View style={[styles.quote, { borderColor: colors.border }]}>
              {post.quoted.unavailable ? (
                <Text style={[styles.meta, { color: colors.textMuted }]}>This post is unavailable.</Text>
              ) : (
                <>
                  <Text style={[styles.name, { color: colors.text }]}>{post.quoted.post.author.displayName}</Text>
                  <RichText text={post.quoted.post.content} numberOfLines={4} />
                </>
              )}
            </View>
          ) : null}

          <View style={styles.actions}>
            <HeartButton
              active={post.viewer.liked}
              count={post.counts.likes}
              label={post.viewer.liked ? 'Unlike post' : 'Like post'}
              onPress={() => toggleLike.mutate(post)}
            />
            <Action
              icon="chatbubble-outline"
              label={post.commentsDisabled ? 'Comments are off' : 'Comments'}
              count={post.counts.comments}
              onPress={openPost}
            />
            <Action icon="paper-plane-outline" label="Share" onPress={() => void share(post)} />
            <Pressable
              onPress={() =>
                toggleBookmark.mutate(post, {
                  onSuccess: () => toast(post.viewer.bookmarked ? 'Removed from saved' : 'Saved', post.viewer.bookmarked ? 'bookmark-outline' : 'bookmark'),
                })
              }
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={post.viewer.bookmarked ? 'Remove from saved' : 'Save'}
              accessibilityState={{ selected: post.viewer.bookmarked }}
              style={({ pressed }) => [styles.action, pressed && { opacity: 0.55 }]}
            >
              <Icon name={post.viewer.bookmarked ? 'bookmark' : 'bookmark-outline'} size={19} color={post.viewer.bookmarked ? colors.text : colors.textMuted} />
            </Pressable>
          </View>
        </View>
      </View>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  card: { paddingHorizontal: space.lg, paddingTop: space.md, paddingBottom: space.sm, borderBottomWidth: StyleSheet.hairlineWidth },
  context: { flexDirection: 'row', alignItems: 'center', gap: 6, marginLeft: 56, marginBottom: 4 },
  row: { flexDirection: 'row', gap: space.md },
  main: { flex: 1, gap: 7 },
  authorLine: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  name: { fontSize: 15, fontWeight: '800', flexShrink: 1 },
  meta: { fontSize: 13 },
  more: { marginLeft: 'auto', paddingLeft: space.sm },
  held: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  media: {
    borderRadius: radius.lg,
    overflow: 'hidden',
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginTop: 2,
    borderWidth: StyleSheet.hairlineWidth,
  },
  cell: { overflow: 'hidden', borderWidth: 1, borderColor: 'transparent' },
  cellFull: { width: '100%', height: '100%' },
  cellHalf: { width: '50%', height: '100%' },
  cellQuarter: { width: '50%', height: '50%' },
  centre: { alignItems: 'center', justifyContent: 'center' },
  play: { borderRadius: 20, padding: 9 },
  poll: { gap: space.sm, marginTop: 2 },
  pollOption: {
    minHeight: 44,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    overflow: 'hidden',
  },
  pollLabel: { flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1 },
  pollText: { fontSize: 14, fontWeight: '600' },
  quote: { borderWidth: 1, borderRadius: radius.md, padding: space.md, gap: 4, marginTop: 2 },
  actions: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 2, paddingRight: space.sm },
  action: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingVertical: 4, minWidth: 44 },
  actionCount: { fontSize: 13, fontWeight: '600' },
});
