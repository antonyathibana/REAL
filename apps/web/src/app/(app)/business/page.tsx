'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { ProfileView } from '@app/types';
import { AccountHub } from '@/components/account-hub';
import { Button, Card, Field, Input } from '@/components/ui';
import { ApiError, api, errorMessage } from '@/lib/api';
import { qk, useMe } from '@/lib/queries';
import { toast } from '@/stores/ui';

/** Public business details shown on the profile: category and contact email. */
function BusinessDetails() {
  const me = useMe().data;
  const qc = useQueryClient();
  const profile = useQuery({ queryKey: qk.profile(me?.username ?? ''), queryFn: () => api.get<ProfileView>(`/users/${me!.username}`), enabled: Boolean(me) });
  const [category, setCategory] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!profile.data) return;
    setCategory(profile.data.category ?? '');
    setContactEmail(profile.data.contactEmail ?? '');
  }, [profile.data]);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setErrors({});
    try {
      await api.patch('/users/me/profile', { category, contactEmail });
      await qc.invalidateQueries({ queryKey: qk.profile(me!.username) });
      toast.success('Business details saved.');
    } catch (err) {
      if (err instanceof ApiError && err.details) setErrors(Object.fromEntries(Object.entries(err.details).map(([k, v]) => [k, v[0] ?? ''])));
      else toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="p-5">
      <h2 className="font-display text-lg font-semibold">Business details</h2>
      <p className="mt-1 text-sm text-fg-muted">Shown publicly on your profile so customers can reach you.</p>
      <form onSubmit={save} className="mt-4 grid gap-4 sm:grid-cols-2" noValidate>
        <Field label="Category" error={errors.category} hint="e.g. Café, Bookshop, NGO">
          {(p) => <Input {...p} value={category} onChange={(e) => setCategory(e.target.value)} maxLength={40} />}
        </Field>
        <Field label="Public contact email" error={errors.contactEmail}>
          {(p) => <Input {...p} type="email" value={contactEmail} onChange={(e) => setContactEmail(e.target.value)} />}
        </Field>
        <div className="sm:col-span-2">
          <Button type="submit" loading={busy}>
            Save details
          </Button>
        </div>
      </form>
    </Card>
  );
}

export default function BusinessPage() {
  return (
    <AccountHub kind="business">
      <BusinessDetails />
    </AccountHub>
  );
}
