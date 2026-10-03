import { useState } from 'react';
import { router } from 'expo-router';
import type { SignupStartView } from '@app/types';
import { AuthLayout } from '../src/components/AuthLayout';
import { Button, ErrorText, TextField } from '../src/components/ui';
import { ApiError, api, errorMessage } from '../src/lib/api';
import { useSignup } from '../src/lib/signup';

/** Sign-up step 1: the college email address. The server works out the college from its domain. */
export default function Register() {
  const draft = useSignup();
  const [email, setEmail] = useState(draft.email);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const value = email.trim().toLowerCase();
    if (!value.includes('@')) {
      setFieldError('Enter your college email address.');
      return;
    }
    setBusy(true);
    setError(null);
    setFieldError(null);
    try {
      const result = await api.post<SignupStartView>('/auth/signup/start', { email: value });
      draft.codeSent(value, result.resendInSec);
      router.push('/verify');
    } catch (err) {
      const field = err instanceof ApiError ? err.field('email') : undefined;
      if (field) setFieldError(field);
      else setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout
      step="Step 1 of 3"
      title="Join your campus"
      subtitle="Enter the email address your college gave you. We'll send it a 6-digit code to prove it's yours."
    >
      <ErrorText>{error}</ErrorText>
      <TextField
        label="College email"
        placeholder="you@yourcollege.ac.in"
        value={email}
        onChangeText={setEmail}
        error={fieldError}
        hint="Personal addresses like Gmail can't be used."
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="email"
        textContentType="emailAddress"
        keyboardType="email-address"
        returnKeyType="send"
        onSubmitEditing={() => void submit()}
        autoFocus
      />
      <Button title="Send code" loading={busy} onPress={() => void submit()} />
    </AuthLayout>
  );
}
