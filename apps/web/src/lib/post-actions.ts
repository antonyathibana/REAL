'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import type { PostView, ReactionType } from '@app/types';
import { confirmDialog, toast } from '@/stores/ui';
import { ApiError, api, errorMessage } from './api';
import { restoreSnapshot, updatePostEverywhere } from './queries';

const bump = (n: number | null, delta: number) => (n === null ? null : Math.max(0, n + delta));

/**
 * Post interactions with optimistic updates: the UI changes immediately
 * everywhere the post appears, and is rolled back if the server refuses.
 */
export function usePostActions() {
  const qc = useQueryClient();

  /** Apply `optimistic` now, run `request`, and undo on failure. */
  const optimistic = useCallback(
    async (postId: string, apply: (post: PostView) => PostView | null, request: () => Promise<unknown>, successMessage?: string) => {
      const snapshot = updatePostEverywhere(qc, postId, apply);
      try {
        await request();
        if (successMessage) toast.success(successMessage);
        return true;
      } catch (err) {
        restoreSnapshot(qc, snapshot);
        if (err instanceof ApiError && err.code === 'CONTACT_NOT_VERIFIED') {
          toast.error('Verify your email or mobile number to do that.');
        } else {
          toast.error(errorMessage(err));
        }
        return false;
      }
    },
    [qc],
  );

  const toggleLike = useCallback(
    (post: PostView) => {
      const liked = !post.viewer.liked;
      return optimistic(
        post.id,
        (p) => ({ ...p, viewer: { ...p.viewer, liked }, counts: { ...p.counts, likes: bump(p.counts.likes, liked ? 1 : -1) } }),
        () => (liked ? api.post(`/posts/${post.id}/like`) : api.delete(`/posts/${post.id}/like`)),
      );
    },
    [optimistic],
  );

  const setReaction = useCallback(
    (post: PostView, type: ReactionType | null) => {
      const had = post.viewer.reaction !== null;
      return optimistic(
        post.id,
        (p) => ({
          ...p,
          viewer: { ...p.viewer, reaction: type },
          counts: { ...p.counts, reactions: Math.max(0, p.counts.reactions + (type && !had ? 1 : !type && had ? -1 : 0)) },
        }),
        () => (type ? api.put(`/posts/${post.id}/reaction`, { type }) : api.delete(`/posts/${post.id}/reaction`)),
      );
    },
    [optimistic],
  );

  const toggleRepost = useCallback(
    (post: PostView) => {
      const reposted = !post.viewer.reposted;
      return optimistic(
        post.id,
        (p) => ({ ...p, viewer: { ...p.viewer, reposted }, counts: { ...p.counts, reposts: Math.max(0, p.counts.reposts + (reposted ? 1 : -1)) } }),
        () => (reposted ? api.post(`/posts/${post.id}/repost`) : api.delete(`/posts/${post.id}/repost`)),
        reposted ? 'Reposted.' : undefined,
      );
    },
    [optimistic],
  );

  const toggleBookmark = useCallback(
    (post: PostView, collectionId?: string | null) => {
      const bookmarked = collectionId !== undefined ? true : !post.viewer.bookmarked;
      return optimistic(
        post.id,
        (p) => ({
          ...p,
          viewer: { ...p.viewer, bookmarked },
          counts: { ...p.counts, bookmarks: Math.max(0, p.counts.bookmarks + (bookmarked === p.viewer.bookmarked ? 0 : bookmarked ? 1 : -1)) },
        }),
        async () => {
          if (bookmarked) await api.post(`/posts/${post.id}/bookmark`, collectionId !== undefined ? { collectionId } : {});
          else await api.delete(`/posts/${post.id}/bookmark`);
          void qc.invalidateQueries({ queryKey: ['bookmarks'] });
          void qc.invalidateQueries({ queryKey: ['collections'] });
        },
        bookmarked ? 'Saved to bookmarks.' : 'Removed from bookmarks.',
      );
    },
    [optimistic, qc],
  );

  /** Hide removes the post from every list on screen. */
  const hide = useCallback(
    (post: PostView, reason: 'HIDDEN' | 'NOT_INTERESTED') =>
      optimistic(
        post.id,
        () => null,
        () => api.post(`/posts/${post.id}/hide`, { reason }),
        reason === 'NOT_INTERESTED' ? 'Got it. You will see less like this.' : 'Post hidden.',
      ),
    [optimistic],
  );

  const remove = useCallback(
    async (post: PostView) => {
      const confirmed = await confirmDialog({
        title: 'Delete this post?',
        description: 'This cannot be undone. It will be removed from your profile, feeds and search.',
        confirmLabel: 'Delete',
        destructive: true,
      });
      if (!confirmed) return false;
      return optimistic(post.id, () => null, () => api.delete(`/posts/${post.id}`), 'Post deleted.');
    },
    [optimistic],
  );

  const share = useCallback(async (post: PostView) => {
    const url = `${window.location.origin}/post/${post.id}`;
    try {
      if (navigator.share) {
        await navigator.share({ url, text: post.content.slice(0, 120) });
      } else {
        await navigator.clipboard.writeText(url);
        toast.success('Link copied.');
      }
      api.post(`/posts/${post.id}/share`).catch(() => undefined);
    } catch (err) {
      // The person dismissed the share sheet: not an error.
      if ((err as Error).name !== 'AbortError') toast.error('Could not share this post.');
    }
  }, []);

  const copyLink = useCallback(async (post: PostView) => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/post/${post.id}`);
      toast.success('Link copied.');
    } catch {
      toast.error('Could not copy the link.');
    }
  }, []);

  const votePoll = useCallback(
    async (post: PostView, optionId: string) => {
      try {
        const updated = await api.post<PostView>(`/posts/${post.id}/poll/vote`, { optionId });
        updatePostEverywhere(qc, post.id, (p) => ({ ...p, poll: updated.poll }));
      } catch (err) {
        toast.error(errorMessage(err));
      }
    },
    [qc],
  );

  return { toggleLike, setReaction, toggleRepost, toggleBookmark, hide, remove, share, copyLink, votePoll };
}
