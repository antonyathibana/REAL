import { StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { brand } from '@app/config/brand';
import type { PublicConfig } from '@app/types';
import { Button, Icon, Screen } from '../src/components/ui';
import { Wordmark } from '../src/components/Wordmark';
import { api } from '../src/lib/api';
import { qk } from '../src/lib/queries';
import { radius, space, type, useTheme } from '../src/theme';

const POINTS = [
  { icon: 'shield-checkmark-outline', title: 'Only real students', text: 'Every account is verified with a college email.' },
  { icon: 'people-outline', title: 'Your people', text: 'Your department, course and batch, in one place.' },
  { icon: 'chatbubble-ellipses-outline', title: 'Easy to talk', text: 'Message your classmates directly.' },
] as const;

export default function Welcome() {
  const { colors } = useTheme();
  const config = useQuery({ queryKey: qk.config, queryFn: () => api.get<PublicConfig>('/config/public') });
  const college = config.data?.campus.college;

  return (
    <Screen edges={['top', 'bottom']}>
      <View style={styles.container}>
        <View style={styles.hero}>
          <Wordmark height={72} />
          <Text style={[type.title, styles.tagline, { color: colors.text }]}>{brand.tagline}</Text>
          {college ? (
            <View style={[styles.pill, { borderColor: colors.border }]}>
              <Icon name="school-outline" size={15} color={colors.text} />
              <Text style={{ color: colors.text, fontSize: 13, fontWeight: '700' }} numberOfLines={1}>
                Now open at {college.shortName ?? college.name}
              </Text>
            </View>
          ) : null}
        </View>

        <View style={styles.points}>
          {POINTS.map((point) => (
            <View key={point.title} style={styles.point}>
              <View style={[styles.pointIcon, { backgroundColor: colors.surfaceMuted }]}>
                <Icon name={point.icon} size={20} color={colors.text} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={{ color: colors.text, fontSize: 15, fontWeight: '800' }}>{point.title}</Text>
                <Text style={{ color: colors.textMuted, fontSize: 14 }}>{point.text}</Text>
              </View>
            </View>
          ))}
        </View>

        <View style={styles.actions}>
          <Button title="Sign up with college email" icon="mail-outline" onPress={() => router.push('/register')} />
          <Button title="I already have an account" variant="secondary" onPress={() => router.push('/login')} />
          <Text style={[styles.note, { color: colors.textMuted }]}>Only students with an official college email address can join.</Text>
        </View>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: space.xl, justifyContent: 'space-between' },
  hero: { alignItems: 'center', gap: space.lg, marginTop: space.xxl },
  tagline: { textAlign: 'center', maxWidth: 300 },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: space.md,
    paddingVertical: 7,
    borderRadius: radius.pill,
    borderWidth: 1,
  },
  points: { gap: space.lg },
  point: { flexDirection: 'row', gap: space.md, alignItems: 'center' },
  pointIcon: { width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center' },
  actions: { gap: space.md },
  note: { textAlign: 'center', fontSize: 13 },
});
