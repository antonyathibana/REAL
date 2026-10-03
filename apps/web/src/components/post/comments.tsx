'use client';

import { useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { Flag, Heart, MessageCircle, MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { limits } from '@app/config/limits';
import type { CommentView, Page, PostView } from '@app/types';
import { ApiError, api, errorMessage } from '@/lib/api';
import { timeAgo } from '@/lib/format';
import { flatten, qk, updatePostEverywhere, useInfiniteList, useMe } from '@/lib/queries';
import { confirmDialog, toast, useUi } from '@/stores/ui';
import { LoadMore } from '../feed';
import { RichText } from '../rich-text';
import { Avatar, Button, EmptyState, ErrorState, Menu, Spinner, UserName, cn } from '../ui';

type Comments = InfiniteData<Page<CommentView>>;

function CommentForm({
  postId,
  parentId,
  onPosted,
  autoFocus,
  placeholder,
}: {
  postId: string;
  parentId?: string;
  onPosted: (comment: CommentView) => void;
  autoFocus?: boolean;
  placeholder: string;
}) {
  const me = useMe().data;
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!me) {
    return (
      <p className="px-4 py-4 text-sm text-fg-muted">
        <Link href={`/login?next=/post/${postId}`} className="font-semibold text-primary hover:underline">
          Log in
        </Link>{' '}
        to join the conversation.
      </p>
    );
  }

  const submit = async (event: React.SyntheticEvent) => {
    event.preventDefault();
    const content = text.trim();
    if (!content || busy) return;
    setBusy(true);
    setError(null);
    try {
      const comment = await api.post<CommentView>(`/posts/${postId}/comments`, { content, parentId });
      setText('');
      onPosted(comment);
    } catch (err) {
      setError(err instanceof ApiError && err.code === 'CONTACT_NOT_VERIFIED' ? 'Verify your email or mobile number to comment.' : errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="flex gap-3 px-4 py-3">
      <Avatar user={me} size={parentId ? 28 : 36} />
      <div className="min-w-0 flex-1">
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void submit(e);
          }}
          // eslint-disable-next-line jsx-a11y/no-autofocus
          autoFocus={autoFocus}
          rows={text.includes('\n') || text.length > 80 ? 3 : 1}
          maxLength={limits.comment.maxLength}
          dir="auto"
          aria-label={placeholder}
          placeholder={placeholder}
          className="w-full resize-none rounded-2xl border border-border bg-muted px-3.5 py-2 text-[15px] focus:border-primary focus:bg-surface focus:outline-none"
        />
        {error && (
          <p role="alert" className="mt-1 text-sm text-danger">
            {error}
          </p>
        )}
        {(text.trim() || parentId) && (
          <div className="mt-2 flex justify-end">
            <Button type="submit" size="sm" loading={busy} disabled={!text.trim()}>
              {parentId ? 'Reply' : 'Comment'}
            </Button>
          </div>
        )}
      </div>
    </form>
  );
}

function CommentItem({ comment, post, isReply }: { comment: CommentView; post: PostView; isReply?: boolean }) {
  const qc = useQueryClient();
  const me = useMe().data;
  const openReport = useUi((s) => s.openReport);
  const [replying, setReplying] = useState(false);
  const [showReplies, setShowReplies] = useState(false);
  const [liked, setLiked] = useState(comment.viewer.liked);
  const [likeCount, setLikeCount] = useState(comment.likeCount);
  const [replyCount, setReplyCount] = useState(comment.replyCount);
  const [content, setContent] = useState(comment.content);
  const [edited, setEdited] = useState(Boolean(comment.editedAt));
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(comment.content);
  const [saving, setSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const threadId = comment.parentId ?? comment.id;
  const replies = useInfiniteList<CommentView>(qk.replies(comment.id), `/comments/${comment.id}/replies`, {}, { enabled: showReplies && !isReply });

  const toggleLike = async () => {
    if (!me) return toast.info('Log in to like comments.');
    const next = !liked;
    setLiked(next);
    setLikeCount((c) => Math.max(0, c + (next ? 1 : -1)));
    try {
      await (next ? api.post(`/comments/${comment.id}/like`) : api.delete(`/comments/${comment.id}/like`));
    } catch (err) {
      setLiked(!next);
      setLikeCount((c) => Math.max(0, c + (next ? -1 : 1)));
      toast.error(errorMessage(err));
    }
  };

  const saveEdit = async () => {
    const next = draft.trim();
    if (!next || next === content) {
      setEditing(false);
      return;
    }
    setSaving(true);
    setEditError(null);
    try {
      const updated = await api.patch<CommentView>(`/comments/${comment.id}`, { content: next });
      setContent(updated.content);
      setEdited(Boolean(updated.editedAt));
      setEditing(false);
      const patch = (data: Comments | undefined) =>
        data ? { ...data, pages: data.pages.map((p) => ({ ...p, items: p.items.map((c) => (c.id === updated.id ? { ...c, content: updated.content, editedAt: updated.editedAt } : c)) })) } : data;
      qc.setQueryData<Comments>(qk.comments(post.id), patch);
      if (comment.parentId) qc.setQueryData<Comments>(qk.replies(comment.parentId), patch);
      toast.success('Comment updated.');
    } catch (err) {
      setEditError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!(await confirmDialog({ title: 'Delete this comment?', description: 'Replies to it will be removed too.', confirmLabel: 'Delete', destructive: true }))) return;
    try {
      await api.delete(`/comments/${comment.id}`);
      const strip = (data: Comments | undefined) =>
        data ? { ...data, pages: data.pages.map((p) => ({ ...p, items: p.items.filter((c) => c.id !== comment.id) })) } : data;
      qc.setQueryData<Comments>(qk.comments(post.id), strip);
      if (comment.parentId) qc.setQueryData<Comments>(qk.replies(comment.parentId), strip);
      updatePostEverywhere(qc, post.id, (p) => ({ ...p, counts: { ...p.counts, comments: Math.max(0, p.counts.comments - 1 - comment.replyCount) } }));
      toast.success('Comment deleted.');
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  return (
    <li className={cn(!isReply && 'border-b border-border')}>
      <div className={cn('flex gap-3 py-3', isReply ? 'pl-0' : 'px-4')}>
        <Link href={`/profile/${comment.author.username}`} className="h-fit shrink-0 rounded-full" aria-label={`${comment.author.displayName}’s profile`}>
          <Avatar user={comment.author} size={isReply ? 28 : 36} />
        </Link>
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-sm">
              <Link href={`/profile/${comment.author.username}`} className="hover:underline">
                <UserName user={comment.author} />
              </Link>
              <span className="text-fg-muted">
                @{comment.author.username} · {timeAgo(comment.createdAt)}
                {edited && ' · edited'}
              </span>
            </p>
            <Menu
              trigger={MoreHorizontal}
              label="Comment actions"
              items={[
                {
                  label: 'Edit comment',
                  icon: Pencil,
                  hidden: !comment.viewer.isAuthor,
                  onSelect: () => {
                    setDraft(content);
                    setEditError(null);
                    setEditing(true);
                  },
                },
                { label: 'Delete comment', icon: Trash2, destructive: true, onSelect: () => void remove(), hidden: !comment.viewer.canDelete },
                {
                  label: 'Report comment',
                  icon: Flag,
                  onSelect: () => openReport({ targetType: 'COMMENT', targetId: comment.id, label: 'comment' }),
                  hidden: comment.viewer.isAuthor || !me,
                },
              ]}
            />
          </div>
          {editing ? (
            <form
              className="mt-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                void saveEdit();
              }}
            >
              <textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setEditing(false);
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void saveEdit();
                }}
                // eslint-disable-next-line jsx-a11y/no-autofocus
                autoFocus
                rows={Math.min(6, Math.max(2, draft.split('\n').length))}
                maxLength={limits.comment.maxLength}
                dir="auto"
                aria-label="Edit your comment"
                className="w-full resize-none rounded-2xl border border-border bg-surface px-3.5 py-2 text-[15px] focus:border-primary focus:outline-none"
              />
              {editError && (
                <p role="alert" className="mt-1 text-sm text-danger">
                  {editError}
                </p>
              )}
              <div className="mt-2 flex justify-end gap-2">
                <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>
                  Cancel
                </Button>
                <Button type="submit" size="sm" loading={saving} disabled={!draft.trim()}>
                  Save
                </Button>
              </div>
            </form>
          ) : (
            <RichText text={content} className="mt-0.5 text-[15px]" />
          )}
          <div className="-ml-2 mt-1 flex items-center gap-1 text-sm text-fg-muted">
            <button
              type="button"
              onClick={() => void toggleLike()}
              aria-pressed={liked}
              aria-label={liked ? 'Unlike comment' : 'Like comment'}
              className={cn('flex h-8 items-center gap-1.5 rounded-full px-2 hover:bg-primary-soft hover:text-primary', liked && 'text-[#E0245E]')}
            >
              <Heart className={cn('size-4', liked && 'fill-current')} aria-hidden />
              {likeCount > 0 && <span className="tabular-nums">{likeCount}</span>}
            </button>
            {me && (
              <button type="button" onClick={() => setReplying((v) => !v)} className="flex h-8 items-center gap-1.5 rounded-full px-2 hover:bg-primary-soft hover:text-primary">
                <MessageCircle className="size-4" aria-hidden /> Reply
              </button>
            )}
          </div>

          {replying && (
            <div className="-mx-4 mt-1">
              <CommentForm
                postId={post.id}
                parentId={threadId}
                autoFocus
                placeholder={`Reply to @${comment.author.username}`}
                onPosted={(reply) => {
                  setReplying(false);
                  setShowReplies(true);
                  if (!isReply) setReplyCount((c) => c + 1);
                  qc.setQueryData<Comments>(qk.replies(threadId), (data) =>
                    data && data.pages.length ? { ...data, pages: data.pages.map((p, i) => (i === data.pages.length - 1 ? { ...p, items: [...p.items, reply] } : p)) } : data,
                  );
                  void qc.invalidateQueries({ queryKey: qk.replies(threadId) });
                  updatePostEverywhere(qc, post.id, (p) => ({ ...p, counts: { ...p.counts, comments: p.counts.comments + 1 } }));
                }}
              />
            </div>
          )}

          {!isReply && replyCount > 0 && (
            <div className="mt-1">
              {!showReplies ? (
                <button type="button" onClick={() => setShowReplies(true)} className="text-sm font-semibold text-primary hover:underline">
                  Show {replyCount} {replyCount === 1 ? 'reply' : 'replies'}
                </button>
              ) : replies.isLoading ? (
                <Spinner className="py-2" />
              ) : (
                <>
                  <ul className="border-l-2 border-border pl-3">
                    {flatten(replies.data).map((reply) => (
                      <CommentItem key={reply.id} comment={reply} post={post} isReply />
                    ))}
                  </ul>
                  {replies.hasNextPage && (
                    <button type="button" onClick={() => void replies.fetchNextPage()} className="mt-1 text-sm font-semibold text-primary hover:underline">
                      Show more replies
                    </button>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </li>
  );
}

export function CommentSection({ post }: { post: PostView }) {
  const qc = useQueryClient();
  const query = useInfiniteList<CommentView>(qk.comments(post.id), `/posts/${post.id}/comments`);
  const comments = flatten(query.data);

  return (
    <section id="comments" aria-label="Comments">
      {post.commentsDisabled && !post.viewer.isAuthor ? (
        <p className="border-b border-border px-4 py-4 text-sm text-fg-muted">Comments are turned off for this post.</p>
      ) : (
        <div className="border-b border-border">
          <CommentForm
            postId={post.id}
            placeholder="Write a comment"
            onPosted={(comment) => {
              qc.setQueryData<Comments>(qk.comments(post.id), (data) =>
                data && data.pages.length ? { ...data, pages: [{ ...data.pages[0]!, items: [comment, ...data.pages[0]!.items] }, ...data.pages.slice(1)] } : data,
              );
              updatePostEverywhere(qc, post.id, (p) => ({ ...p, counts: { ...p.counts, comments: p.counts.comments + 1 } }));
            }}
          />
        </div>
      )}

      {query.isLoading ? (
        <Spinner className="w-full py-10" />
      ) : query.isError ? (
        <ErrorState message={errorMessage(query.error)} onRetry={() => void query.refetch()} />
      ) : comments.length === 0 ? (
        <EmptyState icon={MessageCircle} title="No comments yet" description="Be the first to say something." />
      ) : (
        <>
          <ul>
            {comments.map((comment) => (
              <CommentItem key={comment.id} comment={comment} post={post} />
            ))}
          </ul>
          <LoadMore onVisible={() => void query.fetchNextPage()} loading={query.isFetchingNextPage} hasMore={Boolean(query.hasNextPage)} />
        </>
      )}
    </section>
  );
}
