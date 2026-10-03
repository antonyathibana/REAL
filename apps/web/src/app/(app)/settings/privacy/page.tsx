'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { AUDIENCE_SETTINGS, type AudienceSetting, type Page, type PrivacyView, type UserListItem, type UserSummary } from '@app/types';
import { Avatar, Button, Card, Dialog, Select, Skeleton, Spinner, Switch } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useCampus } from '@/lib/campus';
import { features } from '@/lib/features';
import { qk } from '@/lib/queries';
import { toast } from '@/stores/ui';

const AUDIENCE_LABEL: Record<AudienceSetting, string> = { EVERYONE: 'Everyone', FOLLOWERS: 'My followers', NOBODY: 'No one' };

// `tagPermission` is stored but not offered: tagging people in photos does not exist yet.
const AUDIENCE_FIELDS: { key: 'messagePermission' | 'mentionPermission' | 'commentPermission'; label: string; description: string }[] = [
  { key: 'messagePermission', label: 'Who can message you', description: 'People you don’t follow back always land in message requests first.' },
  { key: 'commentPermission', label: 'Who can comment on your posts', description: 'You can also turn comments off on any single post.' },
  { key: 'mentionPermission', label: 'Who can mention you', description: 'Others can still type your username, but it will not link or notify you.' },
];

type ListKind = 'blocks' | 'mutes' | 'restricted';
const LIST_META: Record<ListKind, { title: string; verb: string; action: string }> = {
  blocks: { title: 'Blocked accounts', verb: 'block', action: 'Unblock' },
  mutes: { title: 'Muted accounts', verb: 'mute', action: 'Unmute' },
  restricted: { title: 'Restricted accounts', verb: 'restrict', action: 'Remove' },
};

function AccountListDialog({ kind, onClose }: { kind: ListKind | null; onClose: () => void }) {
  const qc = useQueryClient();
  const list = useQuery({
    queryKey: ['privacy-list', kind],
    queryFn: () => api.get<Page<UserListItem>>(`/users/me/${kind}`, { limit: 50 }),
    enabled: kind !== null,
  });
  const meta = kind ? LIST_META[kind] : null;

  const undo = async (user: UserListItem) => {
    if (!meta) return;
    try {
      await api.delete(`/users/${user.id}/${meta.verb}`);
      await qc.invalidateQueries({ queryKey: ['privacy-list', kind] });
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  return (
    <Dialog open={kind !== null} onClose={onClose} title={meta?.title ?? ''}>
      {list.isLoading ? (
        <Spinner className="w-full py-8" />
      ) : (list.data?.items ?? []).length === 0 ? (
        <p className="py-8 text-center text-fg-muted">Nobody here.</p>
      ) : (
        <ul className="divide-y divide-border">
          {list.data!.items.map((user) => (
            <li key={user.id} className="flex items-center gap-3 py-2.5">
              <Avatar user={user} size={38} />
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold">{user.displayName}</p>
                <p className="truncate text-sm text-fg-muted">@{user.username}</p>
              </div>
              <Button size="sm" variant="outline" onClick={() => void undo(user)}>
                {meta!.action}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}

export default function PrivacySettingsPage() {
  const qc = useQueryClient();
  const privacy = useQuery({ queryKey: qk.privacy, queryFn: () => api.get<PrivacyView>('/users/me/privacy') });
  const hidden = useQuery({ queryKey: ['story-hidden'], queryFn: () => api.get<UserSummary[]>('/stories/hidden-users'), enabled: features.stories });
  const campus = useCampus().data;
  const [openList, setOpenList] = useState<ListKind | null>(null);

  const patch = async (change: Partial<PrivacyView>) => {
    // Optimistic: flip the control now, reconcile with the server's answer.
    qc.setQueryData<PrivacyView>(qk.privacy, (current) => (current ? { ...current, ...change } : current));
    try {
      qc.setQueryData(qk.privacy, await api.patch<PrivacyView>('/users/me/privacy', change));
      void qc.invalidateQueries({ queryKey: qk.me });
    } catch (err) {
      toast.error(errorMessage(err));
      void qc.invalidateQueries({ queryKey: qk.privacy });
    }
  };

  const unhide = async (userId: string) => {
    try {
      await api.put('/stories/hidden-users', { userIds: (hidden.data ?? []).filter((u) => u.id !== userId).map((u) => u.id) });
      await hidden.refetch();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  if (privacy.isLoading || !privacy.data) {
    return (
      <Card className="space-y-4 p-5" >
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-10 w-full" />
        ))}
      </Card>
    );
  }
  const p = privacy.data;

  return (
    <>
      <Card className="p-5">
        <h2 className="font-display text-lg font-semibold">Account privacy</h2>
        <div className="divide-y divide-border">
          <Switch
            label="Private account"
            description="Only people you approve can follow you and see your posts. Switching back approves pending requests."
            checked={p.isPrivate}
            onChange={(v) => void patch({ isPrivate: v })}
          />
          <Switch label="Hide like counts" description="Other people will not see how many likes your posts get." checked={p.hideLikes} onChange={(v) => void patch({ hideLikes: v })} />
          <Switch
            label="Hide followers and following lists"
            description="Only you can open the lists. The totals remain visible."
            checked={p.hideFollowerList}
            onChange={(v) => void patch({ hideFollowerList: v })}
          />
        </div>
      </Card>

      <Card className="p-5">
        <h2 className="font-display text-lg font-semibold">Interactions</h2>
        <div className="divide-y divide-border">
          {AUDIENCE_FIELDS.map((field) => (
            <div key={field.key} className="flex items-start justify-between gap-4 py-3">
              <div className="min-w-0">
                <label htmlFor={field.key} className="block font-medium">
                  {field.label}
                </label>
                <p className="mt-0.5 text-sm text-fg-muted">{field.description}</p>
              </div>
              <Select id={field.key} value={p[field.key]} onChange={(e) => void patch({ [field.key]: e.target.value as AudienceSetting })} className="h-9 w-36 shrink-0">
                {AUDIENCE_SETTINGS.map((value) => (
                  <option key={value} value={value}>
                    {AUDIENCE_LABEL[value]}
                  </option>
                ))}
              </Select>
            </div>
          ))}
        </div>
      </Card>

      <Card className="p-5">
        <h2 className="font-display text-lg font-semibold">Discoverability and activity</h2>
        <div className="divide-y divide-border">
          {campus && (
            <Switch
              label="Show my department, course and year"
              description={`Students of ${campus.college.shortName ?? campus.college.name} see these on your profile and may be suggested to you as classmates. When off, only your college is shown.`}
              checked={p.showAcademicInfo ?? true}
              onChange={(v) => void patch({ showAcademicInfo: v })}
            />
          )}
          <Switch
            label="Appear in search and suggestions"
            description="When off, your account is not shown in search results or “People you may know”. People with your exact link can still visit."
            checked={p.searchVisible}
            onChange={(v) => void patch({ searchVisible: v })}
          />
          <Switch
            label="Share activity status"
            description="Let others see when you are online and when you have read their messages."
            checked={p.activityVisible}
            onChange={(v) => void patch({ activityVisible: v })}
          />
        </div>
      </Card>

      <Card className="p-5">
        <h2 className="font-display text-lg font-semibold">People you have limited</h2>
        <div className="mt-2 grid gap-2 sm:grid-cols-3">
          {(Object.keys(LIST_META) as ListKind[]).map((kind) => (
            <Button key={kind} variant="outline" onClick={() => setOpenList(kind)}>
              {LIST_META[kind].title}
            </Button>
          ))}
        </div>
      </Card>

      {features.stories && (
      <Card className="p-5">
        <h2 className="font-display text-lg font-semibold">Hide your story from</h2>
        <p className="mt-1 text-sm text-fg-muted">These followers will not see your stories. Add someone from the menu on their profile (“Hide my story”).</p>
        {(hidden.data ?? []).length === 0 ? (
          <p className="mt-3 text-sm text-fg-muted">Your stories are visible to all your followers.</p>
        ) : (
          <ul className="mt-2 divide-y divide-border">
            {hidden.data!.map((user) => (
              <li key={user.id} className="flex items-center gap-3 py-2.5">
                <Avatar user={user} size={34} />
                <span className="min-w-0 flex-1 truncate font-medium">{user.displayName}</span>
                <Button size="sm" variant="outline" onClick={() => void unhide(user.id)}>
                  Show again
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Card>
      )}

      <AccountListDialog kind={openList} onClose={() => setOpenList(null)} />
    </>
  );
}
