import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { PostList } from '../../src/components/PostList';
import { Button, Icon, IconButton, Screen, Segmented, type IconName } from '../../src/components/ui';
import { Wordmark } from '../../src/components/Wordmark';
import { api } from '../../src/lib/api';
import { yearLabel } from '../../src/lib/format';
import { qk, useMe } from '../../src/lib/queries';
import { radius, space, useTheme } from '../../src/theme';

type Mode = 'for-you' | 'following' | 'trending';

const FEEDS: Record<Mode, { path: string; empty: { icon: IconName; title: string; body: string } }> = {
  'for-you': {
    path: '/feed/for-you',
    empty: {
      icon: 'sparkles-outline',
      title: 'Your campus feed is warming up',
      body: 'Posts from students at your college appear here. Follow a few classmates, or write the first post.',
    },
  },
  following: {
    path: '/feed/following',
    empty: { icon: 'people-outline', title: 'Nothing here yet', body: 'Posts from the people you follow appear here, newest first.' },
  },
  trending: {
    path: '/feed/trending',
    empty: { icon: 'trending-up-outline', title: 'Nothing is trending yet', body: 'The posts your campus is talking about most appear here.' },
  },
};

/** "This is my campus": who you are here, shown quietly under the wordmark. */
function CampusStrip() {
  const { colors } = useTheme();
  const me = useMe();
  const campus = me.data?.campus;
  if (!campus) return null;
  const parts = [campus.college.shortName ?? campus.college.name, campus.department?.name, campus.yearOfStudy ? yearLabel(campus.yearOfStudy) : null].filter(
    Boolean,
  );
  return (
    <Pressable
      onPress={() => router.push('/communities')}
      style={[styles.strip, { backgroundColor: colors.surfaceMuted }]}
      accessibilityRole="button"
      accessibilityLabel={`Verified student. ${parts.join(', ')}. Opens Communities.`}
    >
      <Icon name="shield-checkmark" size={14} color={colors.text} />
      <Text style={{ color: colors.text, fontSize: 13, fontWeight: '700' }}>Verified</Text>
      <Text style={{ color: colors.textMuted, fontSize: 13, flexShrink: 1 }} numberOfLines={1}>
        · {parts.join(' · ')}
      </Text>
    </Pressable>
  );
}

export default function Home() {
  const { colors } = useTheme();
  const me = useMe();
  const [mode, setMode] = useState<Mode>('for-you');
  const unread = useQuery({
    queryKey: qk.unreadNotifications,
    queryFn: () => api.get<{ unreadCount: number }>('/notifications/unread-count'),
    refetchInterval: 30_000,
  });
  const feed = FEEDS[mode];
  const canPost = !!me.data?.contactVerified;

  return (
    <Screen>
      <View style={styles.top}>
        <Wordmark height={28} />
        <View style={styles.actions}>
          <IconButton name="search" label="Search" onPress={() => router.push('/discover')} />
          <IconButton
            name="notifications-outline"
            label="Notifications"
            badge={unread.data?.unreadCount}
            onPress={() => router.push('/notifications')}
          />
        </View>
      </View>
      <View style={styles.stripWrap}>
        <CampusStrip />
      </View>
      <Segmented
        value={mode}
        onChange={setMode}
        options={[
          { value: 'for-you', label: 'For you' },
          { value: 'following', label: 'Following' },
          { value: 'trending', label: 'Trending' },
        ]}
      />
      <PostList
        key={mode}
        queryKey={qk.feed(mode)}
        path={feed.path}
        empty={{
          ...feed.empty,
          action:
            mode === 'trending' ? undefined : (
              <Button title="Find classmates" variant="secondary" small icon="people-outline" onPress={() => router.push('/discover')} />
            ),
        }}
      />
      {canPost ? (
        <Pressable
          onPress={() => router.push('/compose')}
          accessibilityRole="button"
          accessibilityLabel="Write a post"
          style={({ pressed }) => [styles.fab, { backgroundColor: colors.fill, transform: [{ scale: pressed ? 0.95 : 1 }] }]}
        >
          <Icon name="add" size={30} color={colors.onFill} />
        </Pressable>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  top: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingLeft: space.lg,
    paddingRight: space.sm,
    paddingTop: space.xs,
  },
  actions: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  stripWrap: { paddingHorizontal: space.lg, paddingTop: space.xs, paddingBottom: space.xs, flexDirection: 'row' },
  strip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.pill,
    maxWidth: '100%',
  },
  fab: {
    position: 'absolute',
    right: space.lg,
    bottom: space.lg,
    width: 58,
    height: 58,
    borderRadius: 29,
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 5,
    shadowColor: '#000000',
    shadowOpacity: 0.22,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
  },
});
