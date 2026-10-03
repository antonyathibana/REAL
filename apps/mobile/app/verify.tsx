import { useEffect, useState } from 'react';
import { Redirect, router } from 'expo-router';
import type { SignupStartView, SignupVerifyView } from '@app/types';
import { AuthLayout } from '../src/components/AuthLayout';
import { Body, Button, ErrorText, TextField } from '../src/components/ui';
import { ApiError, api, errorMessage } from '../src/lib/api';
import { useSignup } from '../src/lib/signup';

function useSecondsUntil(at: number): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return Math.max(0, Math.ceil((at - now) / 1000));
}

/** Sign-up step 2: the emailed 6-digit code. */
export default function Verify() {
  const draft = useSignup();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState(false);
  const wait = useSecondsUntil(draft.resendAt);

  if (!draft.email) return <Redirect href="/register" />;

  const submit = async (value = code) => {
    if (!/^\d{6}$/.test(value)) {
      setError('Enter the 6-digit code from the email.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await api.post<SignupVerifyView>('/auth/signup/verify', { email: draft.email, code: value });
      draft.verified(result.signupToken, result.college);
      router.push('/create-account');
    } catch (err) {
      setError((err instanceof ApiError && err.field('code')) || errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const resend = async () => {
    setResending(true);
    setError(null);
    try {
      const result = await api.post<SignupStartView>('/auth/signup/start', { email: draft.email });
      draft.codeSent(draft.email, result.resendInSec);
      setNotice('A new code is on its way. The previous one no longer works.');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setResending(false);
    }
  };

  /** DEVELOPMENT ONLY: no email is sent in development, so read the code from the API's dev outbox. */
  const fillFromOutbox = async () => {
    try {
      const entries = await api.get<{ params?: { code?: string } }[]>('/auth/dev/outbox', { to: draft.email });
      const latest = entries[entries.length - 1]?.params?.code;
      if (!latest) {
        setError('No code in the development outbox for this address yet.');
        return;
      }
      setCode(latest);
      void submit(latest);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <AuthLayout
      step="Step 2 of 3"
      title="Check your email"
      subtitle={`We sent a 6-digit code to ${draft.email}. It expires in 10 minutes.`}
    >
      <ErrorText>{error}</ErrorText>
      {notice && !error ? <Body muted>{notice}</Body> : null}
      <TextField
        label="Verification code"
        placeholder="123456"
        value={code}
        onChangeText={(text) => {
          const digits = text.replace(/\D/g, '').slice(0, 6);
          setCode(digits);
          if (digits.length === 6) void submit(digits);
        }}
        keyboardType="number-pad"
        autoComplete="one-time-code"
        textContentType="oneTimeCode"
        maxLength={6}
        autoFocus
      />
      <Button title="Verify" loading={busy} onPress={() => void submit()} />
      <Button
        title={wait > 0 ? `Resend code in ${wait}s` : 'Resend code'}
        variant="ghost"
        disabled={wait > 0}
        loading={resending}
        onPress={() => void resend()}
      />
      <Button title="Use a different email" variant="ghost" onPress={() => router.back()} />
      {__DEV__ ? (
        <Button title="Development: fill code from outbox" variant="secondary" small onPress={() => void fillFromOutbox()} />
      ) : null}
    </AuthLayout>
  );
}
