'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, BellOff, Calendar, Camera, EyeOff, Flag, GraduationCap, Link2, Lock, Mail, MapPin, MoreHorizontal, Share2, UserX } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { use, useRef, useState } from 'react';
import { limits } from '@app/config/limits';
import { yearOfStudyLabel, type ConversationView, type ProfileView, type UserListItem } from '@app/types';
import { LoadMore, PostFeed } from '@/components/feed';
import { RichText } from '@/components/rich-text';
import { PageHeader } from '@/components/shell';
import { Avatar, Button, Dialog, EmptyState, ErrorState, Field, IconButton, Input, Menu, Pill, Skeleton, Spinner, Tabs, Textarea, VerifiedBadges } from '@/components/ui';
import { FollowButton, UserRow } from '@/components/user';
import { ApiError, api, errorMessage } from '@/lib/api';
import { features } from '@/lib/features';
import { formatCount, formatMonthYear, hostOf } from '@/lib/format';
import { flatten, qk, useInfiniteList, useMe } from '@/lib/queries';
import { uploadFile, validateFile, waitForMedia } from '@/lib/upload';
import { confirmDialog, toast, useUi } from '@/stores/ui';

type Tab = 'posts' | 'media' | 'reposts' | 'likes';

const ACCOUNT_LABEL = { PERSONAL: null, CREATOR: 'Creator', BUSINESS: 'Business', ORGANIZATION: 'Organisation' } as const;

function ConnectionsDialog({ username, kind, onClose }: { username: string; kind: 'followers' | 'following' | null; onClose: () => void }) {
  const list = useInfiniteList<UserListItem>(qk.connections(username, kind ?? 'followers'), `/users/${username}/${kind ?? 'followers'}`, {}, { enabled: kind !== null });
  const users = flatten(list.data);
  return (
    <Dialog open={kind !== null} onClose={onClose} title={kind === 'following' ? 'Following' : 'Followers'}>
      <div className="-mx-5 -my-4">
        {list.isLoading ? (
          <Spinner className="w-full py-10" />
        ) : list.isError ? (
          <p className="px-5 py-8 text-center text-fg-muted">{errorMessage(list.error)}</p>
        ) : users.length === 0 ? (
          <p className="px-5 py-8 text-center text-fg-muted">{kind === 'following' ? 'Not following anyone yet.' : 'No followers yet.'}</p>
        ) : (
          <>
            {users.map((user) => (
              <UserRow key={user.id} user={user} showBio={false} />
            ))}
            <LoadMore onVisible={() => void list.fetchNextPage()} loading={list.isFetchingNextPage} hasMore={Boolean(list.hasNextPage)} />
          </>
        )}
      </div>
    </Dialog>
  );
}

function EditProfileDialog({ profile, open, onClose }: { profile: ProfileView; open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [form, setForm] = useState({
    displayName: profile.displayName,
    bio: profile.bio,
    website: profile.website ?? '',
    location: profile.location ?? '',
    category: profile.category ?? '',
  });
  const [avatar, setAvatar] = useState<{ id: string; preview: string } | null>(null);
  const [cover, setCover] = useState<{ id: string; preview: string } | null>(null);
  const [uploading, setUploading] = useState<'avatar' | 'cover' | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const avatarInput = useRef<HTMLInputElement>(null);
  const coverInput = useRef<HTMLInputElement>(null);

  const pick = async (file: File | undefined, purpose: 'AVATAR' | 'COVER') => {
    if (!file) return;
    const check = validateFile(file, ['IMAGE']);
    if ('error' in check) return toast.error(check.error);
    setUploading(purpose === 'AVATAR' ? 'avatar' : 'cover');
    try {
      const media = await uploadFile(file, { purpose, kind: 'IMAGE' });
      const ready = await waitForMedia(media.id, 60_000);
      if (ready.status !== 'READY') throw new Error('failed');
      const value = { id: media.id, preview: URL.createObjectURL(file) };
      if (purpose === 'AVATAR') setAvatar(value);
      else setCover(value);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'That image could not be used. Try another one.');
    } finally {
      setUploading(null);
    }
  };

  const save = async () => {
    setBusy(true);
    setErrors({});
    try {
      await api.patch('/users/me/profile', {
        ...form,
        ...(avatar ? { avatarMediaId: avatar.id } : {}),
        ...(cover ? { coverMediaId: cover.id } : {}),
      });
      await Promise.all([qc.invalidateQueries({ queryKey: qk.profile(profile.username) }), qc.invalidateQueries({ queryKey: qk.me })]);
      toast.success('Profile updated.');
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.details) {
        setErrors(Object.fromEntries(Object.entries(err.details).map(([k, v]) => [k, v[0] ?? ''])));
      } else {
        toast.error(errorMessage(err));
      }
    } finally {
      setBusy(false);
    }
  };

  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm((f) => ({ ...f, [key]: e.target.value }));

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Edit profile"
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => void save()} loading={busy} disabled={uploading !== null}>
            Save
          </Button>
        </>
      }
    >
      <div className="relative mb-12">
        <div className="relative h-32 overflow-hidden rounded-2xl bg-muted">
          {(cover?.preview ?? profile.coverUrl) && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={cover?.preview ?? profile.coverUrl!} alt="" className="size-full object-cover" />
          )}
          <button type="button" onClick={() => coverInput.current?.click()} aria-label="Change cover photo" className="absolute inset-0 flex items-center justify-center bg-black/30 text-white opacity-0 transition-opacity hover:opacity-100 focus:opacity-100">
            {uploading === 'cover' ? <Spinner className="text-white" /> : <Camera className="size-6" aria-hidden />}
          </button>
        </div>
        <button type="button" onClick={() => avatarInput.current?.click()} aria-label="Change profile photo" className="group absolute -bottom-10 left-4 rounded-full border-4 border-surface">
          <Avatar user={{ ...profile, avatarUrl: avatar?.preview ?? profile.avatarUrl }} size={84} />
          <span className="absolute inset-0 flex items-center justify-center rounded-full bg-black/40 text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus:opacity-100">
            {uploading === 'avatar' ? <Spinner className="text-white" /> : <Camera className="size-5" aria-hidden />}
          </span>
        </button>
        <input ref={avatarInput} type="file" hidden accept="image/jpeg,image/png,image/webp" onChange={(e) => void pick(e.target.files?.[0], 'AVATAR')} />
        <input ref={coverInput} type="file" hidden accept="image/jpeg,image/png,image/webp" onChange={(e) => void pick(e.target.files?.[0], 'COVER')} />
      </div>

      <div className="space-y-4">
        <Field label="Name" error={errors.displayName}>
          {(p) => <Input {...p} value={form.displayName} onChange={set('displayName')} maxLength={limits.displayName.max} />}
        </Field>
        <Field label="Bio" error={errors.bio} hint={`${form.bio.length}/${limits.bio.max}`}>
          {(p) => <Textarea {...p} value={form.bio} onChange={set('bio')} maxLength={limits.bio.max} rows={3} />}
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Location" error={errors.location}>
            {(p) => <Input {...p} value={form.location} onChange={set('location')} maxLength={60} placeholder="Hometown" />}
          </Field>
          <Field label="Website" error={errors.website}>
            {(p) => <Input {...p} value={form.website} onChange={set('website')} inputMode="url" placeholder="example.in" />}
          </Field>
        </div>
        {profile.accountType !== 'PERSONAL' && (
          <Field label="Category" error={errors.category} hint="Shown under your name, e.g. Photographer or Café.">
            {(p) => <Input {...p} value={form.category} onChange={set('category')} maxLength={40} />}
          </Field>
        )}
      </div>
    </Dialog>
  );
}

function ProfileHeader({ profile }: { profile: ProfileView }) {
  const qc = useQueryClient();
  const router = useRouter();
  const me = useMe().data;
  const openReport = useUi((s) => s.openReport);
  const [editing, setEditing] = useState(false);
  const [connections, setConnections] = useState<'followers' | 'following' | null>(null);
  const relationship = profile.relationship;
  const refresh = () => qc.invalidateQueries({ queryKey: qk.profile(profile.username) });

  const act = async (verb: 'block' | 'mute' | 'restrict', undo: boolean, success: string) => {
    if (verb === 'block' && !undo) {
      const ok = await confirmDialog({
        title: `Block @${profile.username}?`,
        description: 'They will not be able to follow you, message you or see your posts. They are not told that you blocked them.',
        confirmLabel: 'Block',
        destructive: true,
      });
      if (!ok) return;
    }
    try {
      await (undo ? api.delete(`/users/${profile.id}/${verb}`) : api.post(`/users/${profile.id}/${verb}`));
      toast.success(success);
      await refresh();
      void qc.invalidateQueries({ queryKey: ['feed'] });
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const message = async () => {
    try {
      const conversation = await api.post<ConversationView>('/conversations', { type: 'DIRECT', userIds: [profile.id] });
      router.push(`/messages/${conversation.id}`);
    } catch (err) {
      toast.error(err instanceof ApiError && err.code === 'CONTACT_NOT_VERIFIED' ? 'Verify your email or mobile number to send messages.' : errorMessage(err));
    }
  };

  const share = async () => {
    const url = `${window.location.origin}/profile/${profile.username}`;
    try {
      if (navigator.share) await navigator.share({ url, title: profile.displayName });
      else {
        await navigator.clipboard.writeText(url);
        toast.success('Profile link copied.');
      }
    } catch {
      // share sheet dismissed
    }
  };

  const hideStoryFrom = async () => {
    try {
      const current = await api.get<{ id: string }[]>('/stories/hidden-users');
      await api.put('/stories/hidden-users', { userIds: [...new Set([...current.map((u) => u.id), profile.id])] });
      toast.success(`@${profile.username} will no longer see your stories.`);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const typeLabel = ACCOUNT_LABEL[profile.accountType];

  return (
    <section aria-label="Profile">
      <div className="h-36 bg-gradient-to-br from-primary/35 via-accent/25 to-primary-soft sm:h-48">
        {profile.coverUrl && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={profile.coverUrl} alt="" className="size-full object-cover" />
        )}
      </div>
      <div className="px-4 pb-3">
        <div className="flex items-end justify-between gap-3">
          <div className="-mt-12 rounded-full border-4 border-bg bg-bg sm:-mt-14">
            <Avatar user={profile} size={104} ring={features.stories && profile.hasActiveStory ? 'unseen' : undefined} />
          </div>
          <div className="flex items-center gap-2 pb-1">
            {profile.isSelf ? (
              <Button variant="outline" onClick={() => setEditing(true)}>
                Edit profile
              </Button>
            ) : (
              <>
                {profile.canMessage && (
                  <IconButton icon={Mail} label={`Message @${profile.username}`} className="border border-border bg-surface text-fg" onClick={() => void message()} />
                )}
                {relationship?.blocking ? (
                  <Button variant="danger" onClick={() => void act('block', true, `Unblocked @${profile.username}.`)}>
                    Unblock
                  </Button>
                ) : (
                  <FollowButton key={`${relationship?.following}-${relationship?.requested}`} user={profile} relationship={relationship} size="md" onChange={() => void refresh()} />
                )}
              </>
            )}
            <Menu
              trigger={MoreHorizontal}
              label="Profile actions"
              items={[
                { label: 'Share profile', icon: Share2, onSelect: () => void share() },
                {
                  label: relationship?.muting ? 'Unmute' : 'Mute',
                  icon: BellOff,
                  hidden: profile.isSelf || !me,
                  onSelect: () => void act('mute', Boolean(relationship?.muting), relationship?.muting ? 'Unmuted.' : 'Muted. Their posts will not appear in your feeds.'),
                },
                {
                  label: relationship?.restricting ? 'Remove restriction' : 'Restrict',
                  icon: EyeOff,
                  hidden: profile.isSelf || !me,
                  onSelect: () =>
                    void act('restrict', Boolean(relationship?.restricting), relationship?.restricting ? 'Restriction removed.' : 'Restricted. Their comments on your posts are visible only to them.'),
                },
                { label: 'Hide my story', icon: EyeOff, hidden: !features.stories || profile.isSelf || !me || !relationship?.followedBy, onSelect: () => void hideStoryFrom() },
                { label: 'Block', icon: Ban, destructive: true, hidden: profile.isSelf || !me || Boolean(relationship?.blocking), onSelect: () => void act('block', false, `Blocked @${profile.username}.`) },
                { label: 'Report account', icon: Flag, destructive: true, hidden: profile.isSelf || !me, onSelect: () => openReport({ targetType: 'ACCOUNT', targetId: profile.id, label: 'account' }) },
              ]}
            />
          </div>
        </div>

        <div className="mt-3">
          <h2 className="flex items-center gap-1.5 font-display text-2xl font-semibold leading-tight">
            <span className="truncate">{profile.displayName}</span>
            <VerifiedBadges badges={profile.badges} size={22} />
          </h2>
          <p className="flex flex-wrap items-center gap-2 text-fg-muted">
            @{profile.username}
            {relationship?.followedBy && <Pill>Follows you</Pill>}
            {profile.isPrivate && (
              <Pill>
                <Lock className="size-3" aria-hidden /> Private
              </Pill>
            )}
            {typeLabel && <Pill tone="primary">{profile.category ?? typeLabel}</Pill>}
          </p>
          {profile.badges.identity && (
            <p className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-accent-soft px-3 py-1 text-sm font-semibold text-accent">Verified Identity ✓</p>
          )}
        </div>

        {profile.bio && <RichText text={profile.bio} className="mt-3 text-[15px] leading-relaxed" />}

        {/* College, and (unless hidden by its owner) department and year. Sent by the API to students of the same college only. */}
        {profile.campus && (
          <p className="mt-3 flex items-start gap-1.5 text-sm">
            <GraduationCap className="mt-0.5 size-4 shrink-0 text-fg-muted" aria-hidden />
            <span>
              <span className="font-medium">{profile.campus.college}</span>
              {(profile.campus.course ?? profile.campus.department) && (
                <span className="text-fg-muted">
                  {' · '}
                  {[profile.campus.course ?? profile.campus.department, profile.campus.yearOfStudy ? yearOfStudyLabel(profile.campus.yearOfStudy) : profile.campus.batch ? `Batch of ${profile.campus.batch}` : null]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              )}
            </span>
          </p>
        )}

        <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm text-fg-muted">
          {profile.location && (
            <li className="flex items-center gap-1.5">
              <MapPin className="size-4" aria-hidden /> {profile.location}
            </li>
          )}
          {profile.website && (
            <li className="flex items-center gap-1.5">
              <Link2 className="size-4" aria-hidden />
              <a href={profile.website} target="_blank" rel="noopener noreferrer nofollow ugc" className="text-primary hover:underline">
                {hostOf(profile.website)}
              </a>
            </li>
          )}
          <li className="flex items-center gap-1.5">
            <Calendar className="size-4" aria-hidden /> Joined {formatMonthYear(profile.joinedAt)}
          </li>
        </ul>

        <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-sm">
          <span>
            <strong className="font-semibold">{formatCount(profile.postCount)}</strong> <span className="text-fg-muted">posts</span>
          </span>
          {(['followers', 'following'] as const).map((kind) => {
            const count = kind === 'followers' ? profile.followersCount : profile.followingCount;
            const canOpen = profile.isSelf || (profile.canViewContent && !profile.hideFollowerList);
            return canOpen ? (
              <button key={kind} type="button" onClick={() => setConnections(kind)} className="rounded hover:underline">
                <strong className="font-semibold">{formatCount(count)}</strong> <span className="text-fg-muted">{kind}</span>
              </button>
            ) : (
              <span key={kind}>
                <strong className="font-semibold">{formatCount(count)}</strong> <span className="text-fg-muted">{kind}</span>
              </span>
            );
          })}
        </div>

        {profile.mutuals.count > 0 && (
          <p className="mt-3 flex items-center gap-2 text-sm text-fg-muted">
            <span className="flex -space-x-2">
              {profile.mutuals.sample.map((u) => (
                <Avatar key={u.id} user={u} size={22} className="ring-2 ring-bg" />
              ))}
            </span>
            Followed by {profile.mutuals.sample.map((u) => u.displayName).join(', ')}
            {profile.mutuals.count > profile.mutuals.sample.length && ` and ${profile.mutuals.count - profile.mutuals.sample.length} more you follow`}
          </p>
        )}
      </div>

      <EditProfileDialog key={editing ? 'open' : 'closed'} profile={profile} open={editing} onClose={() => setEditing(false)} />
      <ConnectionsDialog username={profile.username} kind={connections} onClose={() => setConnections(null)} />
    </section>
  );
}

export default function ProfilePage({ params }: { params: Promise<{ username: string }> }) {
  const { username: raw } = use(params);
  const username = decodeURIComponent(raw).replace(/^@/, '').toLowerCase();
  const [tab, setTab] = useState<Tab>('posts');
  const profile = useQuery({ queryKey: qk.profile(username), queryFn: () => api.get<ProfileView>(`/users/${username}`), retry: false });

  if (profile.isLoading) {
    return (
      <>
        <PageHeader back title="Profile" />
        <Skeleton className="h-40 w-full rounded-none" />
        <div className="space-y-3 px-4 py-4" aria-busy="true">
          <Skeleton className="size-24 rounded-full" />
          <Skeleton className="h-5 w-48" />
          <Skeleton className="h-4 w-full" />
        </div>
      </>
    );
  }

  if (profile.isError || !profile.data) {
    const notFound = profile.error instanceof ApiError && (profile.error.status === 404 || profile.error.status === 400);
    return (
      <>
        <PageHeader back title="Profile" />
        {notFound ? (
          <EmptyState icon={UserX} title="This account doesn’t exist" description="Check the username, or it may have been removed." />
        ) : (
          <ErrorState message={errorMessage(profile.error)} onRetry={() => void profile.refetch()} />
        )}
      </>
    );
  }

  const data = profile.data;
  const tabs: { value: Tab; label: string }[] = [
    { value: 'posts', label: 'Posts' },
    { value: 'media', label: 'Media' },
    { value: 'reposts', label: 'Reposts' },
    ...(data.isSelf ? [{ value: 'likes' as const, label: 'Likes' }] : []),
  ];

  return (
    <>
      <PageHeader back title={data.displayName} subtitle={`${formatCount(data.postCount)} posts`} />
      <ProfileHeader profile={data} />
      {data.relationship?.blocking ? (
        <EmptyState icon={Ban} title={`You blocked @${data.username}`} description="Unblock them to see their posts." />
      ) : !data.canViewContent ? (
        <EmptyState icon={Lock} title="This account is private" description="Follow this account to see their posts and followers." />
      ) : (
        <>
          <Tabs label="Profile content" tabs={tabs} value={tab} onChange={setTab} />
          <PostFeed
            key={tab}
            queryKey={qk.profilePosts(username, tab)}
            path={`/users/${username}/posts`}
            params={{ tab }}
            emptyTitle={tab === 'posts' ? (data.isSelf ? 'You haven’t posted yet' : 'No posts yet') : tab === 'media' ? 'No photos or videos yet' : tab === 'likes' ? 'No likes yet' : 'No reposts yet'}
            emptyDescription={data.isSelf && tab === 'posts' ? 'Your posts will show up here.' : undefined}
          />
        </>
      )}
    </>
  );
}
