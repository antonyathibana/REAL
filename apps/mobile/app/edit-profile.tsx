import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, ScrollView, StyleSheet } from 'react-native';
import { router } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { limits } from '@app/config/limits';
import type { ProfileView } from '@app/types';
import { Button, ErrorText, Header, LoadingView, Screen, TextField } from '../src/components/ui';
import { ApiError, api, errorMessage } from '../src/lib/api';
import { qk, useMe } from '../src/lib/queries';
import { space } from '../src/theme';

export default function EditProfile() {
  const client = useQueryClient();
  const me = useMe();
  const username = me.data?.username ?? '';
  const profile = useQuery({
    queryKey: qk.profile(username),
    queryFn: () => api.get<ProfileView>(`/users/${encodeURIComponent(username)}`),
    enabled: !!username,
  });
  const [displayName, setDisplayName] = useState('');
  const [bio, setBio] = useState('');
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (profile.data) {
      setDisplayName(profile.data.displayName);
      setBio(profile.data.bio);
    }
  }, [profile.data]);

  const save = async () => {
    if (!displayName.trim()) {
      setErrors({ displayName: 'Enter your name.' });
      return;
    }
    setBusy(true);
    setError(null);
    setErrors({});
    try {
      await api.patch('/users/me/profile', { displayName: displayName.trim(), bio: bio.trim() });
      void client.invalidateQueries({ queryKey: qk.me });
      void client.invalidateQueries({ queryKey: qk.profile(username) });
      router.back();
    } catch (err) {
      if (err instanceof ApiError && err.details) setErrors({ displayName: err.field('displayName'), bio: err.field('bio') });
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen edges={['top', 'bottom']}>
      <Header
        left={<Button title="Cancel" variant="ghost" small onPress={() => router.back()} />}
        title="Edit profile"
        right={<Button title="Save" small loading={busy} disabled={!profile.data} onPress={() => void save()} />}
      />
      {profile.isPending ? (
        <LoadingView />
      ) : (
        <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
          <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
            <ErrorText>{error}</ErrorText>
            <TextField
              label="Name"
              value={displayName}
              onChangeText={setDisplayName}
              error={errors.displayName}
              maxLength={limits.displayName.max}
            />
            <TextField
              label="Bio"
              value={bio}
              onChangeText={setBio}
              error={errors.bio}
              hint={`${bio.length}/${limits.bio.max}`}
              multiline
              maxLength={limits.bio.max}
            />
          </ScrollView>
        </KeyboardAvoidingView>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { padding: space.lg, gap: space.lg },
});
