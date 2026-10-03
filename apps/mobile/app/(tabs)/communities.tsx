import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import type { Page, UserListItem } from '@app/types';
import { UserRow } from '../../src/components/UserRow';
import { Body, Button, Card, Icon, Screen, SectionTitle, type IconName } from '../../src/components/ui';
import { api } from '../../src/lib/api';
import { yearLabel } from '../../src/lib/format';
import { qk, useMe } from '../../src/lib/queries';
import { radius, space, type, useTheme } from '../../src/theme';

/**
 * The campus spaces REAL is building next (docs/campus-mvp.md). The API has
 * no endpoints for them yet, so they are listed honestly as coming, with no
 * placeholder content.
 */
const COMING: { icon: IconName; title: string; body: string }[] = [
  { icon: 'albums-outline', title: 'Department groups', body: 'A private space for your department and your batch.' },
  { icon: 'calendar-outline', title: 'Campus events', body: 'Fests, workshops and talks, with RSVPs.' },
  { icon: 'flag-outline', title: 'Clubs', body: 'Find clubs and societies, and join them.' },
  { icon: 'briefcase-outline', title: 'Opportunities', body: 'Internships, placements and hackathons for your course.' },
  { icon: 'document-text-outline', title: 'Notes & resources', body: 'Share notes and past papers with your classmates.' },
  { icon: 'pricetag-outline', title: 'Student marketplace', body: 'Buy and sell books and gear within campus.' },
  { icon: 'search-circle-outline', title: 'Lost & found', body: 'Report and find lost items on campus.' },
  { icon: 'chatbox-ellipses-outline', title: 'Anonymous discussions', body: 'Speak freely: anonymous to students, verified to REAL.' },
];

export default function Communities() {
  const { colors } = useTheme();
  const me = useMe();
  const campus = me.data?.campus;
  const classmates = useQuery({
    queryKey: qk.suggestions,
    queryFn: () => api.get<UserListItem[] | Page<UserListItem>>('/suggestions/users', { limit: 15 }),
  });
  const people = classmates.data ? (Array.isArray(classmates.data) ? classmates.data : classmates.data.items) : [];

  return (
    <Screen>
      <Text style={[type.display, styles.pageTitle, { color: colors.text }]} accessibilityRole="header">
        Communities
      </Text>
      <ScrollView contentContainerStyle={{ paddingBottom: space.xxl }}>
        {campus ? (
          <View style={{ padding: space.lg }}>
            <Card style={{ gap: space.md }}>
              <View style={styles.cardTop}>
                <View style={[styles.badge, { backgroundColor: colors.fill }]}>
                  <Icon name="school" size={22} color={colors.onFill} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.college, { color: colors.text }]}>{campus.college.name}</Text>
                  <View style={styles.verified}>
                    <Icon name="shield-checkmark" size={14} color={colors.text} />
                    <Text style={{ color: colors.text, fontSize: 13, fontWeight: '700' }}>Verified student</Text>
                  </View>
                </View>
              </View>
              <View style={styles.facts}>
                {campus.department ? <Fact icon="business-outline" text={campus.department.name} /> : null}
                {campus.course ? <Fact icon="book-outline" text={campus.course.name} /> : null}
                {campus.yearOfStudy ? <Fact icon="time-outline" text={yearLabel(campus.yearOfStudy)} /> : null}
                {campus.batch ? <Fact icon="people-outline" text={`Batch ${campus.batch.startYear}–${campus.batch.endYear}`} /> : null}
              </View>
              <Button title="Change department, course or year" variant="secondary" small onPress={() => router.push('/onboarding')} />
            </Card>
          </View>
        ) : null}

        <SectionTitle>Your classmates</SectionTitle>
        {people.length === 0 ? (
          <Body muted style={styles.inlineEmpty}>
            {classmates.isPending
              ? 'Looking for classmates…'
              : 'No classmates have joined yet. Students from your batch, course and department appear here first.'}
          </Body>
        ) : (
          people.map((user) => <UserRow key={user.id} user={user} />)
        )}

        <SectionTitle>Coming to your campus</SectionTitle>
        <View style={{ paddingHorizontal: space.lg, gap: space.sm }}>
          {COMING.map((item) => (
            <View key={item.title} style={[styles.coming, { borderColor: colors.border, backgroundColor: colors.surface }]}>
              <View style={[styles.comingIcon, { backgroundColor: colors.surfaceMuted }]}>
                <Icon name={item.icon} size={22} color={colors.text} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.comingTitle, { color: colors.text }]}>{item.title}</Text>
                <Text style={{ color: colors.textMuted, fontSize: 13 }}>{item.body}</Text>
              </View>
              <View style={[styles.soon, { backgroundColor: colors.surfaceMuted }]}>
                <Text style={{ color: colors.text, fontSize: 11, fontWeight: '800', letterSpacing: 0.5 }}>SOON</Text>
              </View>
            </View>
          ))}
        </View>
      </ScrollView>
    </Screen>
  );
}

function Fact({ icon, text }: { icon: IconName; text: string }) {
  const { colors } = useTheme();
  return (
    <View style={styles.fact}>
      <Icon name={icon} size={16} color={colors.textMuted} />
      <Text style={{ color: colors.text, fontSize: 14 }}>{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  pageTitle: { paddingHorizontal: space.lg, paddingTop: space.sm },
  cardTop: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  badge: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  college: { fontSize: 17, fontWeight: '800' },
  verified: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 },
  facts: { gap: 6 },
  fact: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  inlineEmpty: { paddingHorizontal: space.lg, fontSize: 14 },
  coming: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    padding: space.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
  },
  comingTitle: { fontSize: 15, fontWeight: '700' },
  soon: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: radius.pill },
  comingIcon: { width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center' },
});
