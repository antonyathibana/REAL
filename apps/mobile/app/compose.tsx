import { useState } from 'react';
import { KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Stack, router } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { limits } from '@app/config/limits';
import type { PostView } from '@app/types';
import { Avatar, Button, Chip, ErrorText, Header, Icon, Screen } from '../src/components/ui';
import { api, errorMessage } from '../src/lib/api';
import { useMe } from '../src/lib/queries';
import { radius, space, useTheme } from '../src/theme';

const DURATIONS = [
  { hours: 24, label: '1 day' },
  { hours: 72, label: '3 days' },
  { hours: 168, label: '7 days' },
];

export default function Compose() {
  const { colors } = useTheme();
  const client = useQueryClient();
  const me = useMe();
  const [content, setContent] = useState('');
  const [pollOn, setPollOn] = useState(false);
  const [options, setOptions] = useState(['', '']);
  const [hours, setHours] = useState(24);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const filled = options.map((o) => o.trim()).filter(Boolean);
  // The server requires text, and a poll also needs a question and at least two options.
  const canPost = content.trim().length > 0 && (!pollOn || filled.length >= limits.poll.minOptions);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.post<PostView>('/posts', {
        content: content.trim(),
        visibility: 'PUBLIC',
        ...(pollOn ? { poll: { options: filled, durationHours: hours } } : {}),
      });
      void client.invalidateQueries({ queryKey: ['feed'] });
      if (me.data) void client.invalidateQueries({ queryKey: ['profilePosts', me.data.username] });
      router.back();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen edges={['top', 'bottom']}>
      <Stack.Screen options={{ presentation: 'modal' }} />
      <Header
        left={<Button title="Cancel" variant="ghost" small onPress={() => router.back()} />}
        title="New post"
        right={<Button title="Post" small disabled={!canPost} loading={busy} onPress={() => void submit()} />}
      />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <ErrorText>{error}</ErrorText>
          <View style={styles.row}>
            {me.data ? <Avatar name={me.data.displayName} url={me.data.avatarUrl} seed={me.data.id} size={40} /> : null}
            <TextInput
              value={content}
              onChangeText={setContent}
              placeholder={pollOn ? 'Ask your campus a question…' : 'What’s happening on campus?'}
              placeholderTextColor={colors.textMuted}
              selectionColor={colors.text}
              cursorColor={colors.text}
              multiline
              autoFocus
              maxLength={limits.post.maxLength}
              style={[styles.input, { color: colors.text }]}
              accessibilityLabel="Post text"
            />
          </View>
          <Text style={[styles.counter, { color: colors.textMuted }]}>
            {content.length}/{limits.post.maxLength}
          </Text>

          {pollOn ? (
            <View style={[styles.poll, { borderColor: colors.border }]}>
              {options.map((option, i) => (
                <View key={i} style={styles.optionRow}>
                  <TextInput
                    value={option}
                    onChangeText={(text) => setOptions((prev) => prev.map((o, j) => (j === i ? text : o)))}
                    placeholder={`Option ${i + 1}`}
                    placeholderTextColor={colors.textMuted}
                    selectionColor={colors.text}
                    cursorColor={colors.text}
                    maxLength={limits.poll.optionMaxLength}
                    style={[styles.option, { color: colors.text, borderColor: colors.border, backgroundColor: colors.surface }]}
                    accessibilityLabel={`Poll option ${i + 1}`}
                  />
                  {options.length > limits.poll.minOptions ? (
                    <Pressable
                      onPress={() => setOptions((prev) => prev.filter((_, j) => j !== i))}
                      accessibilityRole="button"
                      accessibilityLabel={`Remove option ${i + 1}`}
                      hitSlop={8}
                    >
                      <Icon name="close-circle" size={20} color={colors.textMuted} />
                    </Pressable>
                  ) : null}
                </View>
              ))}
              {options.length < limits.poll.maxOptions ? (
                <Button title="Add option" variant="ghost" small icon="add" onPress={() => setOptions((prev) => [...prev, ''])} />
              ) : null}
              <View style={styles.durations}>
                {DURATIONS.map((d) => (
                  <Chip key={d.hours} label={d.label} selected={hours === d.hours} onPress={() => setHours(d.hours)} />
                ))}
              </View>
              <Button title="Remove poll" variant="ghost" small onPress={() => setPollOn(false)} />
            </View>
          ) : (
            <View style={[styles.tools, { borderTopColor: colors.border }]}>
              <Button title="Add a poll" variant="secondary" small icon="stats-chart-outline" onPress={() => setPollOn(true)} />
            </View>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { padding: space.lg, gap: space.md },
  row: { flexDirection: 'row', gap: space.md, alignItems: 'flex-start' },
  input: { flex: 1, minHeight: 120, fontSize: 17, lineHeight: 24, textAlignVertical: 'top', paddingTop: 8 },
  counter: { alignSelf: 'flex-end', fontSize: 12 },
  poll: { borderWidth: 1, borderRadius: radius.lg, padding: space.md, gap: space.sm },
  optionRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  option: { flex: 1, height: 44, borderWidth: 1, borderRadius: radius.sm, paddingHorizontal: space.md, fontSize: 15 },
  durations: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  tools: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: space.md, flexDirection: 'row' },
});
