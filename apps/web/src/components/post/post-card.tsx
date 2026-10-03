'use client';

import {
  BarChart3,
  Bookmark,
  Clock,
  EyeOff,
  Flag,
  Globe2,
  Heart,
  Link2,
  Lock,
  MessageCircle,
  MoreHorizontal,
  Pencil,
  Quote,
  Repeat2,
  Share2,
  ShieldAlert,
  SmilePlus,
  ThumbsDown,
  Trash2,
  Users,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { memo, useEffect, useRef, useState } from 'react';
import { REACTION_EMOJI, REACTION_TYPES, type PostView, type ReactionType } from '@app/types';
import { formatCount, formatDateTime, hostOf, timeAgo } from '@/lib/format';
import { usePostActions } from '@/lib/post-actions';
import { useMe } from '@/lib/queries';
import { toast, useUi } from '@/stores/ui';
import { RichText } from '../rich-text';
import { Avatar, Menu, Pill, UserName, cn, type MenuItem } from '../ui';
import { MediaGrid } from './media';

/** Lets a link inside a clickable card be followed without also opening the card. */
const stopPropagation = (event: { stopPropagation(): void }) => event.stopPropagation();

const VISIBILITY_ICON = { PUBLIC: Globe2, FOLLOWERS: Users, ONLY_ME: Lock } as const;
const VISIBILITY_LABEL = { PUBLIC: 'Public', FOLLOWERS: 'Followers only', ONLY_ME: 'Only you' } as const;

function PollBlock({ post }: { post: PostView }) {
  const { votePoll } = usePostActions();
  const poll = post.poll!;
  const showResults = poll.closed || poll.votedOptionId !== null || post.viewer.isAuthor;
  const [pending, setPending] = useState<string | null>(null);

  return (
    <div className="mt-3 space-y-2" onClick={(e) => e.stopPropagation()}>
      {poll.options.map((option) => {
        const share = poll.totalVotes > 0 ? option.voteCount / poll.totalVotes : 0;
        const mine = poll.votedOptionId === option.id;
        if (showResults) {
          return (
            <div key={option.id} className="relative overflow-hidden rounded-xl border border-border px-3.5 py-2.5 text-sm">
              <span className={cn('absolute inset-y-0 left-0', mine ? 'bg-primary-soft' : 'bg-muted')} style={{ width: `${share * 100}%` }} aria-hidden />
              <span className="relative flex items-center justify-between gap-3">
                <span className={cn('font-medium', mine && 'text-primary')}>
                  {option.text}
                  {mine && <span className="sr-only"> (your vote)</span>}
                </span>
                <span className="tabular-nums text-fg-muted">{Math.round(share * 100)}%</span>
              </span>
            </div>
          );
        }
        return (
          <button
            key={option.id}
            type="button"
            disabled={pending !== null}
            onClick={async () => {
              setPending(option.id);
              await votePoll(post, option.id);
              setPending(null);
            }}
            className="w-full rounded-xl border border-primary/50 px-3.5 py-2.5 text-left text-sm font-semibold text-primary transition-colors hover:bg-primary-soft disabled:opacity-60"
          >
            {option.text}
          </button>
        );
      })}
      <p className="text-sm text-fg-muted">
        {formatCount(poll.totalVotes)} {poll.totalVotes === 1 ? 'vote' : 'votes'} · {poll.closed ? 'Final results' : `Ends ${formatDateTime(poll.expiresAt)}`}
      </p>
    </div>
  );
}

function QuotedPost({ quoted }: { quoted: NonNullable<PostView['quoted']> }) {
  if (quoted.unavailable) {
    return <div className="mt-3 rounded-2xl border border-border bg-muted px-4 py-3 text-sm text-fg-muted">This post is unavailable.</div>;
  }
  const { post } = quoted;
  return (
    <Link
      href={`/post/${post.id}`}
      onClick={stopPropagation}
      className="mt-3 block rounded-2xl border border-border p-3.5 transition-colors hover:bg-muted"
    >
      <div className="flex items-center gap-2 text-sm">
        <Avatar user={post.author} size={22} />
        <UserName user={post.author} />
        <span className="truncate text-fg-muted">
          @{post.author.username} · {timeAgo(post.createdAt)}
        </span>
      </div>
      {post.content && <p className="mt-1.5 line-clamp-4 whitespace-pre-wrap break-words text-[15px]">{post.content}</p>}
      {post.media[0]?.thumbUrl && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={post.media[0].thumbUrl} alt="" loading="lazy" className="mt-2 max-h-48 w-full rounded-xl object-cover" />
      )}
    </Link>
  );
}

function ReactionPicker({ post }: { post: PostView }) {
  const { setReaction } = usePostActions();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const current = post.viewer.reaction;

  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-label={current ? `Your reaction: ${current.toLowerCase()}. Change reaction` : 'Add a reaction'}
        aria-haspopup="true"
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}
        className={cn('flex h-9 items-center gap-1.5 rounded-full px-2.5 text-sm text-fg-muted transition-colors hover:bg-primary-soft hover:text-primary', current && 'text-primary')}
      >
        {current ? <span className="text-base leading-none">{REACTION_EMOJI[current]}</span> : <SmilePlus className="size-[18px]" aria-hidden />}
        {post.counts.reactions > 0 && <span className="tabular-nums">{formatCount(post.counts.reactions)}</span>}
      </button>
      {open && (
        <div role="group" aria-label="Reactions" className="absolute bottom-10 left-0 z-30 flex animate-pop-in gap-0.5 rounded-full border border-border bg-surface p-1 shadow-pop">
          {REACTION_TYPES.map((type: ReactionType) => (
            <button
              key={type}
              type="button"
              aria-label={type.toLowerCase()}
              aria-pressed={current === type}
              onClick={(e) => {
                e.stopPropagation();
                setOpen(false);
                void setReaction(post, current === type ? null : type);
              }}
              className={cn('inline-flex size-9 items-center justify-center rounded-full text-xl transition-transform hover:scale-125', current === type && 'bg-primary-soft')}
            >
              {REACTION_EMOJI[type]}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ActionButton({
  icon: Icon,
  label,
  count,
  active,
  activeClass,
  onClick,
  fill,
}: {
  icon: typeof Heart;
  label: string;
  count?: number | null;
  active?: boolean;
  activeClass?: string;
  onClick: () => void;
  fill?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className={cn('flex h-9 items-center gap-1.5 rounded-full px-2.5 text-sm text-fg-muted transition-colors hover:bg-primary-soft hover:text-primary', active && activeClass)}
    >
      <Icon className={cn('size-[18px] transition-transform', active && fill && 'scale-110 fill-current')} aria-hidden />
      {count !== undefined && count !== null && count > 0 && <span className="tabular-nums">{formatCount(count)}</span>}
    </button>
  );
}

export interface PostCardProps {
  post: PostView;
  /** Full view on the post page: no clamp, no click-through, exact timestamp. */
  detail?: boolean;
  autoPlay?: boolean;
  onEdit?: (post: PostView) => void;
}

export const PostCard = memo(function PostCard({ post, detail, autoPlay, onEdit }: PostCardProps) {
  const router = useRouter();
  const me = useMe().data;
  const actions = usePostActions();
  const openComposer = useUi((s) => s.openComposer);
  const openReport = useUi((s) => s.openReport);
  const VisibilityIcon = VISIBILITY_ICON[post.visibility];

  const requireAuth = (fn: () => void) => () => {
    if (!me) {
      toast.info('Log in to do that.');
      router.push(`/login?next=${encodeURIComponent(`/post/${post.id}`)}`);
      return;
    }
    fn();
  };

  const menu: MenuItem[] = [
    { label: 'Copy link', icon: Link2, onSelect: () => void actions.copyLink(post) },
    { label: 'Quote post', icon: Quote, onSelect: requireAuth(() => openComposer(post)) },
    { label: 'Edit post', icon: Pencil, onSelect: () => onEdit?.(post), hidden: !post.viewer.isAuthor || !onEdit },
    { label: 'Hide this post', icon: EyeOff, onSelect: requireAuth(() => void actions.hide(post, 'HIDDEN')), hidden: post.viewer.isAuthor },
    { label: 'Not interested', icon: ThumbsDown, onSelect: requireAuth(() => void actions.hide(post, 'NOT_INTERESTED')), hidden: post.viewer.isAuthor },
    {
      label: 'Report post',
      icon: Flag,
      onSelect: requireAuth(() => openReport({ targetType: post.type === 'VIDEO' || post.type === 'REEL' ? 'VIDEO' : 'POST', targetId: post.id, label: 'post' })),
      hidden: post.viewer.isAuthor,
    },
    { label: 'Delete post', icon: Trash2, destructive: true, onSelect: () => void actions.remove(post), hidden: !post.viewer.isAuthor },
  ];

  const open = () => {
    if (detail) return;
    // Do not hijack text selection.
    if (window.getSelection()?.toString()) return;
    router.push(`/post/${post.id}`);
  };

  return (
    <article
      aria-label={`Post by ${post.author.displayName}`}
      data-post-id={post.id}
      onClick={open}
      className={cn('border-b border-border px-4 py-3.5 transition-colors', !detail && 'cursor-pointer hover:bg-muted/50')}
    >
      {(post.repostedBy || post.reason) && (
        <p className="mb-1.5 flex items-center gap-2 pl-12 text-[13px] font-medium text-fg-muted">
          {post.repostedBy ? (
            <>
              <Repeat2 className="size-3.5" aria-hidden />
              <Link href={`/profile/${post.repostedBy.username}`} onClick={stopPropagation} className="hover:underline">
                {post.repostedBy.id === me?.id ? 'You' : post.repostedBy.displayName} reposted
              </Link>
            </>
          ) : (
            post.reason
          )}
        </p>
      )}

      <div className="flex gap-3">
        <Link href={`/profile/${post.author.username}`} onClick={stopPropagation} className="h-fit shrink-0 rounded-full" aria-label={`${post.author.displayName}'s profile`}>
          <Avatar user={post.author} size={detail ? 48 : 40} />
        </Link>

        <div className="min-w-0 flex-1">
          <header className="flex items-start justify-between gap-2">
            <div className={cn('min-w-0', detail ? 'flex flex-col' : 'flex flex-wrap items-center gap-x-1.5')}>
              <Link href={`/profile/${post.author.username}`} onClick={stopPropagation} className="min-w-0 hover:underline">
                <UserName user={post.author} />
              </Link>
              <span className="flex min-w-0 items-center gap-1.5 text-sm text-fg-muted">
                <span className="truncate">@{post.author.username}</span>
                {!detail && (
                  <>
                    <span aria-hidden>·</span>
                    <time dateTime={post.createdAt} title={formatDateTime(post.createdAt)} className="shrink-0">
                      {timeAgo(post.createdAt)}
                    </time>
                  </>
                )}
                {post.visibility !== 'PUBLIC' && (
                  <span title={VISIBILITY_LABEL[post.visibility]} className="inline-flex shrink-0">
                    <VisibilityIcon className="size-3.5" aria-hidden />
                    <span className="sr-only">{VISIBILITY_LABEL[post.visibility]}</span>
                  </span>
                )}
              </span>
            </div>
            <div onClick={(e) => e.stopPropagation()}>
              <Menu trigger={MoreHorizontal} label="More actions" items={menu} />
            </div>
          </header>

          {post.status === 'PROCESSING' && (
            <Pill tone="primary" className="mt-1.5">
              <Clock className="size-3" aria-hidden /> Processing media — only you can see this for now
            </Pill>
          )}
          {post.status === 'HELD' && (
            <Pill tone="warning" className="mt-1.5">
              <ShieldAlert className="size-3" aria-hidden /> Under review — only you can see this
            </Pill>
          )}

          <RichText text={post.content} clamp={!detail} className={cn('mt-1', detail ? 'text-[17px] leading-relaxed' : 'text-[15px] leading-normal')} />

          {post.linkUrl && post.media.length === 0 && !post.poll && (
            <a
              href={post.linkUrl}
              target="_blank"
              rel="noopener noreferrer nofollow ugc"
              onClick={stopPropagation}
              className="mt-3 flex items-center gap-3 rounded-2xl border border-border px-4 py-3 text-sm transition-colors hover:bg-muted"
            >
              <Link2 className="size-4 shrink-0 text-fg-muted" aria-hidden />
              <span className="truncate font-medium">{hostOf(post.linkUrl)}</span>
            </a>
          )}

          <MediaGrid media={post.media} sensitive={post.isSensitive} autoPlay={autoPlay} />
          {post.poll && <PollBlock post={post} />}
          {post.quoted && <QuotedPost quoted={post.quoted} />}

          {detail && (
            <p className="mt-3 flex flex-wrap items-center gap-x-2 text-sm text-fg-muted">
              <time dateTime={post.createdAt}>{formatDateTime(post.createdAt)}</time>
              {post.editedAt && <span>· Edited</span>}
              <span className="inline-flex items-center gap-1">
                · <BarChart3 className="size-3.5" aria-hidden /> {formatCount(post.counts.views)} views
              </span>
            </p>
          )}
          {!detail && post.editedAt && <p className="mt-1 text-xs text-fg-muted">Edited</p>}

          <footer className="-ml-2.5 mt-1.5 flex items-center justify-between gap-1">
            <div className="flex min-w-0 items-center sm:gap-2">
              <ActionButton
                icon={MessageCircle}
                label={`Comment (${post.counts.comments})`}
                count={post.counts.comments}
                onClick={() => router.push(`/post/${post.id}#comments`)}
              />
              <ActionButton
                icon={Repeat2}
                label={post.viewer.reposted ? 'Undo repost' : 'Repost'}
                count={post.counts.reposts + post.counts.quotes}
                active={post.viewer.reposted}
                activeClass="text-success"
                onClick={requireAuth(() => void actions.toggleRepost(post))}
              />
              <span className="hidden sm:contents">
                <ActionButton icon={Quote} label="Quote post" onClick={requireAuth(() => openComposer(post))} />
              </span>
              <ActionButton
                icon={Heart}
                label={post.viewer.liked ? 'Unlike' : 'Like'}
                count={post.counts.likes}
                active={post.viewer.liked}
                activeClass="text-[#E0245E]"
                fill
                onClick={requireAuth(() => void actions.toggleLike(post))}
              />
              {me && <ReactionPicker post={post} />}
            </div>
            <div className="flex items-center">
              <ActionButton
                icon={Bookmark}
                label={post.viewer.bookmarked ? 'Remove bookmark' : 'Bookmark'}
                active={post.viewer.bookmarked}
                activeClass="text-primary"
                fill
                onClick={requireAuth(() => void actions.toggleBookmark(post))}
              />
              <ActionButton icon={Share2} label="Share" onClick={() => void actions.share(post)} />
            </div>
          </footer>
        </div>
      </div>
    </article>
  );
});

export function PostSkeleton() {
  return (
    <div className="flex gap-3 border-b border-border px-4 py-4" aria-hidden>
      <div className="skeleton size-10 shrink-0 rounded-full" />
      <div className="flex-1 space-y-2.5">
        <div className="skeleton h-3.5 w-40" />
        <div className="skeleton h-3.5 w-full" />
        <div className="skeleton h-3.5 w-3/4" />
        <div className="skeleton mt-3 h-40 w-full rounded-2xl" />
      </div>
    </div>
  );
}
