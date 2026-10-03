import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import type { FollowResult, UserListItem, UserSummary } from '@app/types';
import { api } from '../lib/api';
import { space, useTheme } from '../theme';
import { Avatar, Button, Icon, VerifiedBadge } from './ui';
import { toastError } from './Toast';

export function FollowButton({ user, wide = false }: { user: UserListItem; wide?: boolean }) {
  const client = useQueryClient();
  const [state, setState] = useState<FollowResult['state']>(
    user.relationship?.following ? 'FOLLOWING' : user.relationship?.requested ? 'REQUESTED' : 'NONE',
  );
  const [busy, setBusy] = useState(false);

  const toggle = async () => {
    setBusy(true);
    try {
      if (state === 'NONE') {
        const result = await api.post<FollowResult>(`/users/${user.id}/follow`);
        setState(result.state);
      } else {
        await api.delete(`/users/${user.id}/follow`);
        setState('NONE');
      }
      void client.invalidateQueries({ queryKey: ['profile', user.username] });
      void client.invalidateQueries({ queryKey: ['feed', 'following'] });
    } catch (err) {
      toastError('Something went wrong', err);
    } finally {
      setBusy(false);
    }
  };

  const followsYou = user.relationship?.followedBy && state === 'NONE';
  return (
    <Button
      small
      title={state === 'FOLLOWING' ? 'Following' : state === 'REQUESTED' ? 'Requested' : followsYou ? 'Follow back' : 'Follow'}
      variant={state === 'NONE' ? 'primary' : 'secondary'}
      loading={busy}
      style={wide ? { flex: 1 } : undefined}
      onPress={() => void toggle()}
    />
  );
}

/** A person in a list: avatar, name, @username, why they are suggested, follow. */
export function UserRow({ user, showFollow = true }: { user: UserListItem | UserSummary; showFollow?: boolean }) {
  const { colors } = useTheme();
  const item = 'relationship' in user ? user : null;
  const verified = user.badges.identity || user.badges.official;
  return (
    <Pressable
      onPress={() => router.push({ pathname: '/user/[username]', params: { username: user.username } })}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.surfaceMuted }]}
      accessibilityRole="button"
      accessibilityLabel={`${user.displayName}, @${user.username}${item?.reason ? `. ${item.reason}` : ''}`}
    >
      <Avatar name={user.displayName} url={user.avatarUrl} seed={user.id} size={48} />
      <View style={styles.text}>
        <View style={styles.nameLine}>
          <Text style={[styles.name, { color: colors.text }]} numberOfLines={1}>
            {user.displayName}
          </Text>
          {verified ? <VerifiedBadge /> : null}
        </View>
        <Text style={[styles.meta, { color: colors.textMuted }]} numberOfLines={1}>
          @{user.username}
        </Text>
        {item?.reason ? (
          <View style={styles.reason}>
            <Icon name="school-outline" size={13} color={colors.text} />
            <Text style={[styles.meta, { color: colors.text, fontWeight: '600' }]} numberOfLines={1}>
              {item.reason}
            </Text>
          </View>
        ) : null}
      </View>
      {showFollow && item && !item.relationship?.blocking ? <FollowButton user={item} /> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.lg, paddingVertical: space.md },
  text: { flex: 1, gap: 1 },
  nameLine: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  name: { fontSize: 15, fontWeight: '800', flexShrink: 1 },
  meta: { fontSize: 13 },
  reason: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 },
});
