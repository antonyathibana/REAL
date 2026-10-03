'use client';

import { useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { FollowResult, RelationshipView, UserListItem, UserSummary } from '@app/types';
import { ApiError, api, errorMessage } from '@/lib/api';
import { useMe } from '@/lib/queries';
import { toast } from '@/stores/ui';
import { Avatar, Button, UserName, cn } from './ui';

type FollowState = 'NONE' | 'FOLLOWING' | 'REQUESTED';

export function followStateOf(relationship: RelationshipView | null | undefined): FollowState {
  if (relationship?.following) return 'FOLLOWING';
  if (relationship?.requested) return 'REQUESTED';
  return 'NONE';
}

/**
 * Follow / Following / Requested. Updates instantly and reverts if the
 * server refuses; hovering "Following" reveals "Unfollow".
 */
export function FollowButton({
  user,
  relationship,
  size = 'sm',
  onChange,
}: {
  user: Pick<UserSummary, 'id' | 'username'>;
  relationship: RelationshipView | null | undefined;
  size?: 'sm' | 'md';
  onChange?: (state: FollowState) => void;
}) {
  const me = useMe().data;
  const qc = useQueryClient();
  const router = useRouter();
  const [state, setState] = useState<FollowState>(followStateOf(relationship));
  const [busy, setBusy] = useState(false);
  const [hover, setHover] = useState(false);

  if (me?.id === user.id) return null;
  if (relationship?.blocking) return null;

  const toggle = async () => {
    if (!me) {
      router.push(`/login?next=/profile/${user.username}`);
      return;
    }
    const previous = state;
    const optimistic: FollowState = previous === 'NONE' ? 'FOLLOWING' : 'NONE';
    setState(optimistic);
    setBusy(true);
    try {
      const result =
        previous === 'NONE' ? await api.post<FollowResult>(`/users/${user.id}/follow`) : await api.delete<FollowResult>(`/users/${user.id}/follow`);
      setState(result.state);
      onChange?.(result.state);
      if (result.state === 'REQUESTED') toast.info('Follow request sent.');
      void qc.invalidateQueries({ queryKey: ['profile', user.username] });
      void qc.invalidateQueries({ queryKey: ['suggestions'] });
    } catch (err) {
      setState(previous);
      toast.error(err instanceof ApiError && err.code === 'CONTACT_NOT_VERIFIED' ? 'Verify your email or mobile number to follow people.' : errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const label = state === 'FOLLOWING' ? (hover ? 'Unfollow' : 'Following') : state === 'REQUESTED' ? (hover ? 'Cancel request' : 'Requested') : relationship?.followedBy ? 'Follow back' : 'Follow';
  return (
    <Button
      size={size}
      variant={state === 'NONE' ? 'secondary' : 'outline'}
      disabled={busy}
      onClick={(e) => {
        e.stopPropagation();
        e.preventDefault();
        void toggle();
      }}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onFocus={() => setHover(true)}
      onBlur={() => setHover(false)}
      aria-label={`${label} @${user.username}`}
      className={cn('min-w-24', state !== 'NONE' && hover && 'border-danger text-danger')}
    >
      {label}
    </Button>
  );
}

export function UserRow({ user, showBio = true, compact }: { user: UserListItem; showBio?: boolean; compact?: boolean }) {
  return (
    <div className={cn('flex items-start gap-3', compact ? 'py-2.5' : 'border-b border-border px-4 py-3.5')}>
      <Link href={`/profile/${user.username}`} className="shrink-0 rounded-full" aria-label={`${user.displayName}’s profile`}>
        <Avatar user={user} size={compact ? 40 : 44} />
      </Link>
      <div className="min-w-0 flex-1">
        <Link href={`/profile/${user.username}`} className="block min-w-0 hover:underline">
          <UserName user={user} className="max-w-full" />
        </Link>
        <p className="truncate text-sm text-fg-muted">@{user.username}</p>
        {user.reason && <p className="mt-0.5 truncate text-xs text-fg-muted">{user.reason}</p>}
        {showBio && user.bio && !compact && <p className="mt-1 line-clamp-2 text-sm">{user.bio}</p>}
      </div>
      <FollowButton user={user} relationship={user.relationship} />
    </div>
  );
}

export function UserRowSkeleton({ compact }: { compact?: boolean }) {
  return (
    <div className={cn('flex items-center gap-3', compact ? 'py-2.5' : 'border-b border-border px-4 py-3.5')} aria-hidden>
      <div className="skeleton size-10 rounded-full" />
      <div className="flex-1 space-y-2">
        <div className="skeleton h-3.5 w-32" />
        <div className="skeleton h-3 w-20" />
      </div>
      <div className="skeleton h-8 w-20 rounded-full" />
    </div>
  );
}
