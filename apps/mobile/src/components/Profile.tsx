import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ConversationView, ProfileView } from '@app/types';
import { api, errorMessage } from '../lib/api';
import { compactCount, yearLabel } from '../lib/format';
import { qk } from '../lib/queries';
import { radius, space, type, useTheme } from '../theme';
import { confirmSheet, showSheet } from './ActionSheet';
import { PostList } from './PostList';
import { RichText } from './RichText';
import { toast, toastError } from './Toast';
import { FollowButton } from './UserRow';
import { Avatar, Button, ErrorView, Header, Icon, IconButton, LoadingView, VerifiedBadge, type IconName } from './ui';

function Stat({ value, label }: { value: number; label: string }) {
  const { colors } = useTheme();
  return (
    <View style={styles.stat} accessible accessibilityLabel={`${value} ${label}`}>
      <Text style={[styles.statValue, { color: colors.text }]}>{compactCount(value)}</Text>
      <Text style={{ color: colors.textMuted, fontSize: 13 }}>{label}</Text>
    </View>
  );
}

/** A labelled piece of campus identity: department, course, year. */
function IdentityTag({ icon, text }: { icon: IconName; text: string }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.tag, { backgroundColor: colors.surfaceMuted }]}>
      <Icon name={icon} size={14} color={colors.text} />
      <Text style={{ color: colors.text, fontSize: 13, fontWeight: '600' }}>{text}</Text>
    </View>
  );
}

function ProfileHeader({ profile }: { profile: ProfileView }) {
  const { colors } = useTheme();
  const client = useQueryClient();
  const [opening, setOpening] = useState(false);
  const campus = profile.campus;

  const message = async () => {
    setOpening(true);
    try {
      const conversation = await api.post<ConversationView>('/conversations', { type: 'DIRECT', userIds: [profile.id] });
      void client.invalidateQueries({ queryKey: ['conversations'] });
      router.push({ pathname: '/chat/[id]', params: { id: conversation.id } });
    } catch (err) {
      toastError('Could not open chat', err);
    } finally {
      setOpening(false);
    }
  };

  return (
    <View style={[styles.header, { borderBottomColor: colors.border }]}>
      <View style={styles.top}>
        <Avatar name={profile.displayName} url={profile.avatarUrl} seed={profile.id} size={84} />
        <View style={styles.stats}>
          <Stat value={profile.postCount} label="Posts" />
          <Stat value={profile.followersCount} label="Followers" />
          <Stat value={profile.followingCount} label="Following" />
        </View>
      </View>

      <View style={{ gap: 2 }}>
        <View style={styles.nameLine}>
          <Text style={[type.title, { color: colors.text, flexShrink: 1 }]}>{profile.displayName}</Text>
          {profile.badges.identity || profile.badges.official ? <VerifiedBadge size={18} /> : null}
        </View>
        <Text style={{ color: colors.textMuted, fontSize: 14 }}>@{profile.username}</Text>
      </View>

      {campus ? (
        <View style={{ gap: space.sm }}>
          <View style={styles.college}>
            <Icon name="shield-checkmark" size={16} color={colors.text} />
            <Text style={{ color: colors.text, fontSize: 14, fontWeight: '700', flex: 1 }}>{campus.college}</Text>
          </View>
          {campus.department || campus.course || campus.yearOfStudy ? (
            <View style={styles.tags}>
              {campus.department ? <IdentityTag icon="business-outline" text={campus.department} /> : null}
              {campus.course ? <IdentityTag icon="book-outline" text={campus.course} /> : null}
              {campus.yearOfStudy ? <IdentityTag icon="time-outline" text={yearLabel(campus.yearOfStudy)} /> : null}
              {campus.batch ? <IdentityTag icon="people-outline" text={`Batch ${campus.batch}`} /> : null}
            </View>
          ) : null}
        </View>
      ) : null}

      {profile.bio ? <RichText text={profile.bio} /> : null}
      {profile.mutuals.count > 0 && !profile.isSelf ? (
        <View style={styles.mutuals}>
          <View style={styles.mutualAvatars}>
            {profile.mutuals.sample.slice(0, 3).map((u, i) => (
              <View key={u.id} style={{ marginLeft: i ? -8 : 0 }}>
                <Avatar name={u.displayName} url={u.avatarUrl} seed={u.id} size={22} ring />
              </View>
            ))}
          </View>
          <Text style={{ color: colors.textMuted, fontSize: 13, flex: 1 }} numberOfLines={2}>
            Followed by {profile.mutuals.sample.map((u) => u.displayName).slice(0, 2).join(', ')}
            {profile.mutuals.count > 2 ? ` and ${profile.mutuals.count - 2} more` : ''}
          </Text>
        </View>
      ) : null}

      <View style={styles.buttons}>
        {profile.isSelf ? (
          <>
            <Button title="Edit profile" variant="secondary" small style={{ flex: 1 }} onPress={() => router.push('/edit-profile')} />
            <Button title="Settings" variant="secondary" small icon="settings-outline" style={{ flex: 1 }} onPress={() => router.push('/settings')} />
          </>
        ) : profile.relationship?.blocking ? (
          <Button
            title="Unblock"
            variant="secondary"
            small
            style={{ flex: 1 }}
            onPress={() =>
              void api
                .delete(`/users/${profile.id}/block`)
                .then(() => {
                  toast('Unblocked');
                  return client.invalidateQueries({ queryKey: qk.profile(profile.username) });
                })
                .catch((err: unknown) => toastError('Something went wrong', err))
            }
          />
        ) : (
          <>
            <FollowButton user={profile} wide />
            {profile.canMessage ? (
              <Button
                title="Message"
                variant="secondary"
                small
                icon="chatbubble-ellipses-outline"
                style={{ flex: 1 }}
                loading={opening}
                onPress={() => void message()}
              />
            ) : null}
          </>
        )}
      </View>
    </View>
  );
}

function openMenu(profile: ProfileView, onBlocked: () => void) {
  showSheet(`@${profile.username}`, [
    {
      label: 'Block',
      icon: 'ban-outline',
      destructive: true,
      onPress: () =>
        confirmSheet({
          title: `Block ${profile.displayName}?`,
          message: "They won't be able to see your posts or message you, and won't be told.",
          confirmLabel: 'Block',
          icon: 'ban-outline',
          onConfirm: () =>
            void api
              .post(`/users/${profile.id}/block`)
              .then(() => {
                toast('Blocked', 'ban-outline');
                onBlocked();
              })
              .catch((err: unknown) => toastError('Something went wrong', err)),
        }),
    },
    { label: 'Report', icon: 'flag-outline', onPress: () => router.push({ pathname: '/report', params: { type: 'ACCOUNT', id: profile.id } }) },
  ]);
}

/** A student's profile and posts. Used for the Profile tab and for anyone else's profile. */
export function Profile({ username, back = false }: { username: string; back?: boolean }) {
  const client = useQueryClient();
  const profile = useQuery({
    queryKey: qk.profile(username),
    queryFn: () => api.get<ProfileView>(`/users/${encodeURIComponent(username)}`),
  });

  if (profile.isPending) {
    return (
      <>
        <Header back={back} title={`@${username}`} />
        <LoadingView />
      </>
    );
  }
  if (profile.isError) {
    return (
      <>
        <Header back={back} title={`@${username}`} />
        <ErrorView message={errorMessage(profile.error)} onRetry={() => void profile.refetch()} />
      </>
    );
  }

  const p = profile.data;
  return (
    <>
      <Header
        back={back}
        title={p.isSelf ? 'Profile' : p.displayName}
        right={
          p.isSelf ? (
            <IconButton name="settings-outline" label="Settings" onPress={() => router.push('/settings')} />
          ) : (
            <IconButton
              name="ellipsis-horizontal"
              label="More options"
              onPress={() => openMenu(p, () => void client.invalidateQueries({ queryKey: qk.profile(username) }))}
            />
          )
        }
      />
      {p.canViewContent ? (
        <PostList
          queryKey={qk.profilePosts(username)}
          path={`/users/${encodeURIComponent(username)}/posts`}
          query={{ tab: 'posts' }}
          header={<ProfileHeader profile={p} />}
          empty={{
            icon: 'document-text-outline',
            title: p.isSelf ? 'Share your first post' : 'No posts yet',
            body: p.isSelf ? 'Say hello to your campus from Home.' : undefined,
          }}
        />
      ) : (
        <>
          <ProfileHeader profile={p} />
          <ErrorView message="This account is private. Follow it to see its posts." />
        </>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  header: { padding: space.lg, gap: space.md, borderBottomWidth: StyleSheet.hairlineWidth },
  top: { flexDirection: 'row', alignItems: 'center', gap: space.lg },
  stats: { flex: 1, flexDirection: 'row', justifyContent: 'space-around' },
  stat: { alignItems: 'center' },
  statValue: { fontSize: 19, fontWeight: '800' },
  nameLine: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  college: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  tag: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, paddingVertical: 5, borderRadius: radius.pill },
  mutuals: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  mutualAvatars: { flexDirection: 'row' },
  buttons: { flexDirection: 'row', gap: space.sm },
});
