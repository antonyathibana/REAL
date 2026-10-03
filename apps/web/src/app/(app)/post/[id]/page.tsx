'use client';

import { useQuery } from '@tanstack/react-query';
import { FileQuestion } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { use, useEffect, useState } from 'react';
import type { PostView } from '@app/types';
import { Composer } from '@/components/post/composer';
import { CommentSection } from '@/components/post/comments';
import { PostCard, PostSkeleton } from '@/components/post/post-card';
import { PageHeader } from '@/components/shell';
import { Dialog, EmptyState, ErrorState } from '@/components/ui';
import { ApiError, api, errorMessage } from '@/lib/api';
import { qk, useMe } from '@/lib/queries';

export default function PostPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const me = useMe().data;
  const [editing, setEditing] = useState(false);
  const post = useQuery({
    queryKey: qk.post(id),
    queryFn: () => api.get<PostView>(`/posts/${id}`),
    retry: false,
    // While media is processing, keep checking so the post updates by itself.
    refetchInterval: (query) => (query.state.data?.status === 'PROCESSING' ? 4000 : false),
  });

  // Count the view once the post is on screen.
  useEffect(() => {
    if (post.data && me) api.post('/posts/views', { postIds: [post.data.id] }).catch(() => undefined);
  }, [post.data?.id, me?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Jump to the comments when arriving from a comment link.
  useEffect(() => {
    if (post.data && window.location.hash === '#comments') document.getElementById('comments')?.scrollIntoView({ block: 'start' });
  }, [post.data?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const missing = post.error instanceof ApiError && post.error.status === 404;

  return (
    <>
      <PageHeader back title="Post" documentTitle={false} />
      {post.isLoading ? (
        <PostSkeleton />
      ) : missing ? (
        <EmptyState
          icon={FileQuestion}
          title="This post is unavailable"
          description="It may have been deleted, or you may not have permission to see it."
          action={
            <Link href={me ? '/home' : '/explore'} className="inline-flex h-10 items-center rounded-full bg-primary px-5 text-sm font-semibold text-white hover:bg-primary-hover">
              {me ? 'Back to your feed' : 'Explore posts'}
            </Link>
          }
        />
      ) : post.isError ? (
        <ErrorState message={errorMessage(post.error)} onRetry={() => void post.refetch()} />
      ) : post.data ? (
        <>
          <PostCard post={post.data} detail onEdit={() => setEditing(true)} />
          {post.data.status === 'ACTIVE' && <CommentSection post={post.data} />}
          <Dialog open={editing} onClose={() => setEditing(false)} title="Edit post" size="lg">
            {editing && (
              <Composer
                editing={post.data}
                compact
                autoFocus
                onDone={() => {
                  setEditing(false);
                  void post.refetch();
                }}
              />
            )}
          </Dialog>
        </>
      ) : (
        // The post was removed from the cache (deleted): leave the page.
        <EmptyState icon={FileQuestion} title="Post deleted" action={<button type="button" onClick={() => router.back()} className="font-semibold text-primary">Go back</button>} />
      )}
    </>
  );
}
