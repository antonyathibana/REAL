import { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Redirect, router } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { CampusView, OnboardingOptionsView } from '@app/types';
import { AuthLayout } from '../src/components/AuthLayout';
import { Body, Button, Chip, ErrorText, ErrorView, Icon, LoadingView, SectionTitle } from '../src/components/ui';
import { api, errorMessage } from '../src/lib/api';
import { yearLabel } from '../src/lib/format';
import { qk, useMe } from '../src/lib/queries';
import { radius, space, useTheme } from '../src/theme';

function Option({ label, detail, selected, onPress }: { label: string; detail?: string; selected: boolean; onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      style={[
        styles.option,
        { borderColor: selected ? colors.text : colors.border, borderWidth: selected ? 2 : 1, backgroundColor: selected ? colors.selected : colors.surface },
      ]}
    >
      <View style={{ flex: 1 }}>
        <Text style={[styles.optionText, { color: colors.text, fontWeight: selected ? '800' : '600' }]}>{label}</Text>
        {detail ? <Text style={{ color: colors.textMuted, fontSize: 13 }}>{detail}</Text> : null}
      </View>
      <Icon name={selected ? 'checkmark-circle' : 'ellipse-outline'} size={22} color={selected ? colors.text : colors.textMuted} />
    </Pressable>
  );
}

/** Department, course and year: chosen from the student's own college only. Also used to correct them later. */
export default function Onboarding() {
  const client = useQueryClient();
  const me = useMe();
  const options = useQuery({
    queryKey: qk.onboarding,
    queryFn: () => api.get<OnboardingOptionsView>('/campus/onboarding'),
    enabled: !!me.data?.campus,
  });
  const current = me.data?.campus;
  const [departmentId, setDepartmentId] = useState<string | null>(current?.department?.id ?? null);
  const [courseId, setCourseId] = useState<string | null>(current?.course?.id ?? null);
  const [year, setYear] = useState<number | null>(current?.yearOfStudy ?? null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const department = useMemo(
    () => options.data?.departments.find((d) => d.id === departmentId) ?? null,
    [options.data, departmentId],
  );
  const course = department?.courses.find((c) => c.id === courseId) ?? null;

  // A department with a single course needs no second choice.
  useEffect(() => {
    if (department && department.courses.length === 1 && courseId !== department.courses[0].id) {
      setCourseId(department.courses[0].id);
    }
  }, [department, courseId]);

  if (me.isPending) return <LoadingView />;
  if (!me.data) return <Redirect href="/welcome" />;
  if (!me.data.campus) return <Redirect href="/home" />;

  const editing = me.data.campus.onboarded;
  const academicYear = options.data?.academicYear;
  const batch =
    course && year && academicYear
      ? `${academicYear - (year - 1)}–${academicYear - (year - 1) + course.durationYears}`
      : null;

  const submit = async () => {
    if (!department || !course || !year) {
      setError('Choose your department, course and year.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const campus = await api.post<CampusView>('/campus/onboarding', {
        departmentId: department.id,
        courseId: course.id,
        yearOfStudy: year,
      });
      client.setQueryData(qk.me, (prev: typeof me.data) => (prev ? { ...prev, campus } : prev));
      void client.invalidateQueries({ queryKey: qk.me });
      void client.invalidateQueries({ queryKey: qk.suggestions });
      if (editing && router.canGoBack()) router.back();
      else router.replace('/home');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout
      back={editing}
      title={editing ? 'Your campus' : 'Set up your campus'}
      subtitle={`${me.data.campus.college.name}. This places you with your department and batch.`}
    >
      {options.isPending ? (
        <LoadingView />
      ) : options.isError ? (
        <ErrorView message={errorMessage(options.error)} onRetry={() => void options.refetch()} />
      ) : (
        <>
          <ErrorText>{error}</ErrorText>
          <View style={styles.group}>
            <SectionTitle>Department</SectionTitle>
            {options.data.departments.map((d) => (
              <Option
                key={d.id}
                label={d.name}
                selected={d.id === departmentId}
                onPress={() => {
                  setDepartmentId(d.id);
                  setCourseId(null);
                  setYear(null);
                }}
              />
            ))}
          </View>

          {department ? (
            <View style={styles.group}>
              <SectionTitle>Course</SectionTitle>
              {department.courses.map((c) => (
                <Option
                  key={c.id}
                  label={c.name}
                  detail={`${c.durationYears} years`}
                  selected={c.id === courseId}
                  onPress={() => {
                    setCourseId(c.id);
                    if (year && year > c.durationYears) setYear(null);
                  }}
                />
              ))}
            </View>
          ) : null}

          {course ? (
            <View style={styles.group}>
              <SectionTitle>Year</SectionTitle>
              <View style={styles.chips}>
                {Array.from({ length: course.durationYears }, (_, i) => i + 1).map((y) => (
                  <Chip key={y} label={yearLabel(y)} selected={year === y} onPress={() => setYear(y)} />
                ))}
              </View>
              {batch ? <Body muted>Batch {batch}</Body> : null}
            </View>
          ) : null}

          <Button
            title={editing ? 'Save' : 'Continue'}
            loading={busy}
            disabled={!department || !course || !year}
            onPress={() => void submit()}
          />
        </>
      )}
    </AuthLayout>
  );
}

const styles = StyleSheet.create({
  group: { gap: space.sm },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
  },
  optionText: { fontSize: 15, fontWeight: '600' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
});
