'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useState } from 'react';
import { academicYearStart, batchForYearOfStudy, batchLabel, yearOfStudyLabel } from '@app/types';
import { Button, ErrorState, Field, Select, Spinner } from '@/components/ui';
import { ApiError, errorMessage } from '@/lib/api';
import { useAuthActions, useRequireAuth } from '@/lib/auth';
import { campusApi, campusKeys, useCampus } from '@/lib/campus';

/**
 * Onboarding: department → course → year.
 *
 * The lists come from the server and contain only the student's own college.
 * The choices are sent back as ids and checked again there, so this screen
 * cannot put a student in another college's department however it is driven.
 *
 * `/onboarding?edit=1` is the same form, reached from Settings, for a student
 * who picked the wrong thing. The server applies the same checks either way.
 */
export default function OnboardingPage() {
  return (
    <Suspense>
      <Onboarding />
    </Suspense>
  );
}

function Onboarding() {
  const me = useRequireAuth();
  const router = useRouter();
  const editing = useSearchParams().get('edit') === '1';
  const qc = useQueryClient();
  const { logout } = useAuthActions();
  const campus = useCampus();
  const options = useQuery({ queryKey: campusKeys.onboarding, queryFn: campusApi.onboardingOptions, enabled: Boolean(me), retry: false });

  const [departmentId, setDepartmentId] = useState('');
  const [courseId, setCourseId] = useState('');
  const [yearOfStudy, setYearOfStudy] = useState('');
  const [errors, setErrors] = useState<{ departmentId?: string; courseId?: string; yearOfStudy?: string; form?: string }>({});
  const [busy, setBusy] = useState(false);

  // Already set up, and not here to change it: there is nothing to do.
  const current = campus.data;
  const done = Boolean(current?.onboarded) && !editing;
  useEffect(() => {
    if (done) router.replace('/home');
  }, [done, router]);

  // Correcting details: start from what is recorded.
  useEffect(() => {
    if (!editing || !current?.onboarded) return;
    setDepartmentId((value) => value || current.department?.id || '');
    setCourseId((value) => value || current.course?.id || '');
    setYearOfStudy((value) => value || (current.yearOfStudy ? String(current.yearOfStudy) : ''));
  }, [editing, current]);

  const department = useMemo(() => options.data?.departments.find((d) => d.id === departmentId) ?? null, [options.data, departmentId]);
  const course = useMemo(() => department?.courses.find((c) => c.id === courseId) ?? null, [department, courseId]);
  const years = course ? Array.from({ length: course.durationYears }, (_, i) => i + 1) : [];
  const batch = course && yearOfStudy ? batchForYearOfStudy(Number(yearOfStudy), course.durationYears) : null;

  if (!me) return null;
  if (options.isLoading || campus.isLoading || done) return <Spinner className="w-full py-10" />;

  // Accounts that are not students (staff) have no campus profile to set up.
  if (options.error instanceof ApiError && options.error.status === 403) {
    return (
      <div className="text-center">
        <h1 className="font-display text-3xl font-semibold tracking-tight">Nothing to set up</h1>
        <p className="mt-2 text-fg-muted">This account is not a student account, so it has no campus profile.</p>
        <Button size="lg" className="mt-6 w-full" onClick={() => router.replace('/home')}>
          Continue
        </Button>
      </div>
    );
  }
  if (options.isError || !options.data) return <ErrorState message={errorMessage(options.error)} onRetry={() => void options.refetch()} />;

  const { college, departments } = options.data;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const next: typeof errors = {};
    if (!departmentId) next.departmentId = 'Choose your department';
    if (!courseId) next.courseId = 'Choose your course';
    if (!yearOfStudy) next.yearOfStudy = 'Choose your year';
    setErrors(next);
    if (Object.keys(next).length > 0) return;

    setBusy(true);
    try {
      const membership = await campusApi.completeOnboarding({ departmentId, courseId, yearOfStudy: Number(yearOfStudy) });
      qc.setQueryData(campusKeys.membership, membership);
      await qc.invalidateQueries({ queryKey: ['me'] });
      router.replace(editing ? '/settings' : '/home');
    } catch (err) {
      if (err instanceof ApiError) {
        const fields = { departmentId: err.field('departmentId'), courseId: err.field('courseId'), yearOfStudy: err.field('yearOfStudy') };
        setErrors(fields.departmentId || fields.courseId || fields.yearOfStudy ? fields : { form: err.message });
      } else {
        setErrors({ form: errorMessage(err) });
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <p className="mb-3 text-xs font-semibold uppercase tracking-[0.12em] text-fg-muted">{college.shortName ?? college.name}</p>
      <h1 className="font-display text-3xl font-semibold tracking-tight">{editing ? 'Your academic details' : `Welcome to ${college.name}`}</h1>
      <p className="mt-1.5 text-fg-muted">
        {editing ? 'Correct your department, course or year.' : 'Tell us what you study so we can show you your classmates and your department.'}
      </p>

      {departments.length === 0 ? (
        <p role="status" className="mt-6 rounded-xl bg-primary-soft px-4 py-3 text-sm">
          {college.name} has not published its departments on REAL yet. Please check back soon.
        </p>
      ) : (
        <form onSubmit={submit} noValidate className="mt-6 space-y-4">
          <Field label="Department" error={errors.departmentId}>
            {({ invalid, ...p }) => (
              <Select
                {...p}
                aria-invalid={invalid || undefined}
                value={departmentId}
                onChange={(e) => {
                  setDepartmentId(e.target.value);
                  setCourseId('');
                  setYearOfStudy('');
                  setErrors((current) => ({ ...current, departmentId: undefined, form: undefined }));
                }}
              >
                <option value="">Choose your department</option>
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>

          <Field label="Course" error={errors.courseId}>
            {({ invalid, ...p }) => (
              <Select
                {...p}
                aria-invalid={invalid || undefined}
                value={courseId}
                disabled={!department}
                onChange={(e) => {
                  setCourseId(e.target.value);
                  setYearOfStudy('');
                  setErrors((current) => ({ ...current, courseId: undefined, form: undefined }));
                }}
              >
                <option value="">{department ? 'Choose your course' : 'Choose a department first'}</option>
                {department?.courses.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>

          <Field
            label="Year"
            error={errors.yearOfStudy}
            hint={batch ? `Batch of ${batchLabel(batch)}` : `Academic year ${academicYearStart()}–${String(academicYearStart() + 1).slice(2)}`}
          >
            {({ invalid, ...p }) => (
              <Select
                {...p}
                aria-invalid={invalid || undefined}
                value={yearOfStudy}
                disabled={!course}
                onChange={(e) => {
                  setYearOfStudy(e.target.value);
                  setErrors((current) => ({ ...current, yearOfStudy: undefined, form: undefined }));
                }}
              >
                <option value="">{course ? 'Choose your year' : 'Choose a course first'}</option>
                {years.map((year) => (
                  <option key={year} value={year}>
                    {yearOfStudyLabel(year)}
                  </option>
                ))}
              </Select>
            )}
          </Field>

          {errors.form && (
            <p role="alert" className="rounded-xl bg-danger-soft px-4 py-3 text-sm text-danger">
              {errors.form}
            </p>
          )}

          <Button type="submit" size="lg" className="w-full" loading={busy}>
            {editing ? 'Save' : 'Continue'}
          </Button>
        </form>
      )}

      <p className="mt-5 text-sm text-fg-muted">
        Other students of {college.shortName ?? college.name} can see your department, course and year. You can hide them in Settings → Privacy, and correct them later
        in Settings.
      </p>

      <p className="mt-5 border-t border-border pt-5 text-center text-sm text-fg-muted">
        {editing ? (
          <button type="button" onClick={() => router.replace('/settings')} className="font-semibold text-primary hover:underline">
            Cancel
          </button>
        ) : (
          <>
            Wrong account?{' '}
            <button type="button" onClick={() => void logout()} className="font-semibold text-primary hover:underline">
              Log out
            </button>
          </>
        )}
      </p>
    </>
  );
}
