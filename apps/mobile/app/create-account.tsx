import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Redirect, router } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { limits } from '@app/config/limits';
import type { MeView } from '@app/types';
import { AuthLayout } from '../src/components/AuthLayout';
import { Body, Button, ErrorText, Icon, TextField } from '../src/components/ui';
import { ApiError, api, errorMessage } from '../src/lib/api';
import { suggestUsername } from '../src/lib/format';
import { qk } from '../src/lib/queries';
import { useSignup } from '../src/lib/signup';
import { radius, space, useTheme } from '../src/theme';

/** Sign-up step 3: name, username and password for the confirmed address. */
export default function CreateAccount() {
  const { colors } = useTheme();
  const client = useQueryClient();
  const draft = useSignup();
  const [displayName, setDisplayName] = useState('');
  const [username, setUsername] = useState('');
  const [usernameEdited, setUsernameEdited] = useState(false);
  const [password, setPassword] = useState('');
  const [accepted, setAccepted] = useState(false);
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!draft.signupToken) return <Redirect href="/register" />;

  const submit = async () => {
    const local: Record<string, string | undefined> = {};
    if (!displayName.trim()) local.displayName = 'Enter your name.';
    if (!limits.username.pattern.test(username)) local.username = 'Use 3–24 lowercase letters, numbers or underscores.';
    if (password.length < limits.password.min) local.password = `Use at least ${limits.password.min} characters.`;
    if (!accepted) local.acceptTerms = 'Accept the Terms and Privacy Policy to continue.';
    setErrors(local);
    if (Object.values(local).some(Boolean)) return;

    setBusy(true);
    setError(null);
    try {
      const { user } = await api.post<{ user: MeView }>('/auth/signup/complete', {
        signupToken: draft.signupToken,
        username,
        displayName: displayName.trim(),
        password,
        acceptTerms: true,
      });
      draft.reset();
      client.clear();
      client.setQueryData(qk.me, user);
      router.replace('/onboarding');
    } catch (err) {
      if (err instanceof ApiError && err.details) {
        setErrors({
          displayName: err.field('displayName'),
          username: err.field('username'),
          password: err.field('password'),
          acceptTerms: err.field('acceptTerms'),
        });
      }
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout
      step="Step 3 of 3"
      title="Create your account"
      subtitle={draft.college ? `Verified student of ${draft.college.name}.` : undefined}
    >
      <ErrorText>{error}</ErrorText>
      <TextField
        label="Your name"
        value={displayName}
        onChangeText={(text) => {
          setDisplayName(text);
          if (!usernameEdited) setUsername(suggestUsername(text));
        }}
        error={errors.displayName}
        autoComplete="name"
        textContentType="name"
        maxLength={limits.displayName.max}
      />
      <TextField
        label="Username"
        value={username}
        onChangeText={(text) => {
          setUsernameEdited(true);
          setUsername(text.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, limits.username.max));
        }}
        error={errors.username}
        hint="This is how classmates find you. Your email is never shown."
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="username-new"
      />
      <TextField
        label="Password"
        value={password}
        onChangeText={setPassword}
        error={errors.password}
        hint={`At least ${limits.password.min} characters.`}
        secureTextEntry
        autoComplete="new-password"
        textContentType="newPassword"
      />
      <Pressable
        onPress={() => setAccepted((v) => !v)}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: accepted }}
        style={styles.terms}
      >
        <View
          style={[
            styles.box,
            { borderColor: errors.acceptTerms ? colors.text : colors.border },
            accepted && { backgroundColor: colors.fill, borderColor: colors.fill },
          ]}
        >
          {accepted ? <Icon name="checkmark" size={16} color={colors.onFill} /> : null}
        </View>
        <Body style={{ flex: 1 }}>I accept the REAL Terms of Service and Privacy Policy, and I am 18 or older.</Body>
      </Pressable>
      {errors.acceptTerms ? <Body style={{ color: colors.text, fontSize: 13, fontWeight: '700' }}>{errors.acceptTerms}</Body> : null}
      <Button title="Create account" loading={busy} onPress={() => void submit()} />
    </AuthLayout>
  );
}

const styles = StyleSheet.create({
  terms: { flexDirection: 'row', gap: space.md, alignItems: 'flex-start' },
  box: {
    width: 24,
    height: 24,
    borderWidth: 2,
    borderRadius: radius.sm / 2,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },
});
