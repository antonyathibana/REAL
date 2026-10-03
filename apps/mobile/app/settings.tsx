import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { router } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { PrivacyView } from '@app/types';
import { Button, Header, Icon, Screen, SectionTitle, type IconName } from '../src/components/ui';
import { api } from '../src/lib/api';
import { API_URL } from '../src/lib/config';
import { yearLabel } from '../src/lib/format';
import { qk, useMe } from '../src/lib/queries';
import { space, useTheme } from '../src/theme';
import { toastError } from '../src/components/Toast';

function Row({ icon, label, value, onPress }: { icon: IconName; label: string; value?: string; onPress?: () => void }) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      style={({ pressed }) => [styles.row, { borderBottomColor: colors.border }, pressed && { backgroundColor: colors.surfaceMuted }]}
      accessibilityRole={onPress ? 'button' : undefined}
    >
      <Icon name={icon} size={20} color={colors.textMuted} />
      <View style={{ flex: 1 }}>
        <Text style={{ color: colors.text, fontSize: 15 }}>{label}</Text>
        {value ? <Text style={{ color: colors.textMuted, fontSize: 13 }}>{value}</Text> : null}
      </View>
      {onPress ? <Icon name="chevron-forward" size={18} color={colors.textMuted} /> : null}
    </Pressable>
  );
}

export default function Settings() {
  const { colors } = useTheme();
  const client = useQueryClient();
  const me = useMe();
  const privacy = useQuery({ queryKey: qk.privacy, queryFn: () => api.get<PrivacyView>('/users/me/privacy') });
  const [leaving, setLeaving] = useState(false);
  const campus = me.data?.campus;

  const setShowAcademic = async (value: boolean) => {
    const previous = privacy.data;
    if (previous) client.setQueryData(qk.privacy, { ...previous, showAcademicInfo: value });
    try {
      await api.patch('/users/me/privacy', { showAcademicInfo: value });
      if (me.data) void client.invalidateQueries({ queryKey: qk.profile(me.data.username) });
    } catch (err) {
      if (previous) client.setQueryData(qk.privacy, previous);
      toastError('Not saved', err);
    }
  };

  const logout = async () => {
    setLeaving(true);
    try {
      await api.post('/auth/logout');
    } catch {
      // Signed out locally either way.
    }
    client.clear();
    client.setQueryData(qk.me, null);
    router.replace('/welcome');
  };

  return (
    <Screen>
      <Header back title="Settings" />
      <ScrollView contentContainerStyle={{ paddingBottom: space.xxl * 2 }}>
        <SectionTitle>Account</SectionTitle>
        <Row icon="person-outline" label="Username" value={me.data ? `@${me.data.username}` : undefined} />
        <Row icon="mail-outline" label="College email" value={me.data?.email ?? undefined} />
        <Row icon="create-outline" label="Edit profile" onPress={() => router.push('/edit-profile')} />

        <SectionTitle>Your campus</SectionTitle>
        <Row icon="school-outline" label={campus?.college.name ?? 'College'} value="Verified from your college email" />
        <Row
          icon="business-outline"
          label="Department, course and year"
          value={
            campus?.onboarded
              ? [campus.department?.name, campus.course?.name, campus.yearOfStudy ? yearLabel(campus.yearOfStudy) : null]
                  .filter(Boolean)
                  .join(' · ')
              : 'Not set'
          }
          onPress={() => router.push('/onboarding')}
        />

        <SectionTitle>Privacy</SectionTitle>
        <View style={[styles.row, { borderBottomColor: colors.border }]}>
          <Icon name="eye-outline" size={20} color={colors.textMuted} />
          <View style={{ flex: 1 }}>
            <Text style={{ color: colors.text, fontSize: 15 }}>Show my department, course and year</Text>
            <Text style={{ color: colors.textMuted, fontSize: 13 }}>
              Only students of your college ever see these. Your college is always shown.
            </Text>
          </View>
          <Switch
            value={privacy.data?.showAcademicInfo ?? true}
            disabled={!privacy.data}
            onValueChange={(value) => void setShowAcademic(value)}
            trackColor={{ true: colors.fill, false: colors.border }}
            thumbColor={(privacy.data?.showAcademicInfo ?? true) ? colors.onFill : colors.textMuted}
            ios_backgroundColor={colors.border}
            accessibilityLabel="Show my department, course and year"
          />
        </View>

        <View style={{ padding: space.lg, gap: space.md }}>
          <Button title="Log out" variant="secondary" icon="log-out-outline" loading={leaving} onPress={() => void logout()} />
          {__DEV__ ? <Text style={{ color: colors.textMuted, fontSize: 12, textAlign: 'center' }}>API: {API_URL}</Text> : null}
        </View>
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
});
