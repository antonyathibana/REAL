import { useState } from 'react';
import { router } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import type { MeView } from '@app/types';
import { AuthLayout } from '../src/components/AuthLayout';
import { Body, Button, ErrorText, TextField } from '../src/components/ui';
import { ApiError, api, errorMessage } from '../src/lib/api';
import { qk } from '../src/lib/queries';

export default function Login() {
  const client = useQueryClient();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!identifier.trim() || !password) {
      setError('Enter your college email or username, and your password.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { user } = await api.post<{ user: MeView }>('/auth/login', { identifier: identifier.trim(), password });
      client.clear();
      client.setQueryData(qk.me, user);
      router.replace(user.campus && !user.campus.onboarded ? '/onboarding' : '/home');
    } catch (err) {
      setError(err instanceof ApiError && err.code === 'VALIDATION_ERROR' ? 'Check your details and try again.' : errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout title="Welcome back" subtitle="Log in with your college email or username.">
      <ErrorText>{error}</ErrorText>
      <TextField
        label="College email or username"
        value={identifier}
        onChangeText={setIdentifier}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="username"
        textContentType="username"
        keyboardType="email-address"
        returnKeyType="next"
      />
      <TextField
        label="Password"
        value={password}
        onChangeText={setPassword}
        secureTextEntry
        autoComplete="current-password"
        textContentType="password"
        returnKeyType="go"
        onSubmitEditing={() => void submit()}
      />
      <Button title="Log in" loading={busy} onPress={() => void submit()} />
      <Body muted style={{ textAlign: 'center', fontSize: 13 }}>
        New to REAL? Go back and sign up with your college email.
      </Body>
    </AuthLayout>
  );
}
