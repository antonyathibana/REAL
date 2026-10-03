import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { toast } from '../src/components/Toast';
import { Button, ErrorText, Header, Icon, Screen, TextField } from '../src/components/ui';
import { api, errorMessage } from '../src/lib/api';
import { radius, space, useTheme } from '../src/theme';

/** Report reasons as in packages/types/src/enums.ts (REPORT_REASONS). */
const REASONS = [
  { value: 'SPAM', label: 'Spam' },
  { value: 'HARASSMENT', label: 'Harassment or bullying' },
  { value: 'HATE', label: 'Hate speech' },
  { value: 'VIOLENCE', label: 'Violence or threats' },
  { value: 'SEXUAL_CONTENT', label: 'Sexual content' },
  { value: 'IMPERSONATION', label: 'Pretending to be someone else' },
  { value: 'FRAUD', label: 'Scam or fraud' },
  { value: 'MISINFORMATION', label: 'False information' },
  { value: 'COPYRIGHT', label: 'Copyright' },
  { value: 'OTHER', label: 'Something else' },
] as const;

const NOUN: Record<string, string> = { POST: 'post', COMMENT: 'comment', ACCOUNT: 'account', MESSAGE: 'message', PROFILE: 'profile' };

export default function Report() {
  const { colors } = useTheme();
  const { type, id } = useLocalSearchParams<{ type: string; id: string }>();
  const [reason, setReason] = useState<string | null>(null);
  const [details, setDetails] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!reason) return;
    setBusy(true);
    setError(null);
    try {
      await api.post('/reports', { targetType: type, targetId: id, reason, ...(details.trim() ? { details: details.trim() } : {}) });
      router.back();
      toast('Report sent. Thank you.', 'flag');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen edges={['top', 'bottom']}>
      <Stack.Screen options={{ presentation: 'modal' }} />
      <Header left={<Button title="Cancel" variant="ghost" small onPress={() => router.back()} />} title={`Report ${NOUN[type] ?? 'content'}`} />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={{ color: colors.textMuted, fontSize: 14 }}>
          Why are you reporting this? Reports are confidential: the person is not told who reported them.
        </Text>
        <ErrorText>{error}</ErrorText>
        <View style={{ gap: space.sm }}>
          {REASONS.map((r) => {
            const selected = reason === r.value;
            return (
              <Pressable
                key={r.value}
                onPress={() => setReason(r.value)}
                accessibilityRole="radio"
                accessibilityState={{ selected }}
                style={[styles.reason, { borderColor: selected ? colors.text : colors.border, borderWidth: selected ? 2 : 1, backgroundColor: selected ? colors.selected : colors.surface }]}
              >
                <Text style={{ color: colors.text, fontSize: 15, flex: 1 }}>{r.label}</Text>
                <Icon name={selected ? 'checkmark-circle' : 'ellipse-outline'} size={22} color={selected ? colors.text : colors.textMuted} />
              </Pressable>
            );
          })}
        </View>
        <TextField label="Anything else? (optional)" value={details} onChangeText={setDetails} multiline maxLength={1000} />
        <Button title="Submit report" disabled={!reason} loading={busy} onPress={() => void submit()} />
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { padding: space.lg, gap: space.lg, paddingBottom: space.xxl * 2 },
  reason: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
  },
});
