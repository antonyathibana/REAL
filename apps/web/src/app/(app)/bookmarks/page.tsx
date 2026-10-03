'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bookmark, FolderPlus, Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { limits } from '@app/config/limits';
import type { BookmarkCollectionView } from '@app/types';
import { PostFeed } from '@/components/feed';
import { PageHeader } from '@/components/shell';
import { Button, Dialog, Field, IconButton, Input, cn } from '@/components/ui';
import { ApiError, api, errorMessage } from '@/lib/api';
import { useRequireAuth } from '@/lib/auth';
import { qk } from '@/lib/queries';
import { confirmDialog, toast } from '@/stores/ui';

export default function BookmarksPage() {
  const me = useRequireAuth();
  const qc = useQueryClient();
  const [selected, setSelected] = useState<string | null>(null);
  const [editor, setEditor] = useState<{ id: string | null; name: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const collections = useQuery({ queryKey: qk.collections, queryFn: () => api.get<BookmarkCollectionView[]>('/bookmarks/collections'), enabled: Boolean(me) });

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!editor?.name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      if (editor.id) await api.patch(`/bookmarks/collections/${editor.id}`, { name: editor.name });
      else await api.post('/bookmarks/collections', { name: editor.name });
      await qc.invalidateQueries({ queryKey: qk.collections });
      setEditor(null);
    } catch (err) {
      setError(err instanceof ApiError ? (err.field('name') ?? err.message) : errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (collection: BookmarkCollectionView) => {
    const ok = await confirmDialog({
      title: `Delete “${collection.name}”?`,
      description: 'The posts in it stay in your bookmarks.',
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!ok) return;
    try {
      await api.delete(`/bookmarks/collections/${collection.id}`);
      if (selected === collection.id) setSelected(null);
      await qc.invalidateQueries({ queryKey: qk.collections });
      toast.success('Collection deleted.');
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  if (!me) return null;
  const list = collections.data ?? [];
  const current = list.find((c) => c.id === selected);

  return (
    <>
      <PageHeader
        title="Bookmarks"
        subtitle="Only you can see what you save"
        action={
          <Button variant="outline" size="sm" icon={FolderPlus} onClick={() => setEditor({ id: null, name: '' })}>
            New collection
          </Button>
        }
      >
        <div className="scrollbar-none flex gap-2 overflow-x-auto px-4 pb-2.5" role="tablist" aria-label="Collections">
          {[{ id: null as string | null, name: 'All saved', count: undefined as number | undefined }, ...list].map((c) => (
            <button
              key={c.id ?? 'all'}
              type="button"
              role="tab"
              aria-selected={selected === c.id}
              onClick={() => setSelected(c.id)}
              className={cn(
                'shrink-0 rounded-full border px-3.5 py-1.5 text-sm font-semibold transition-colors',
                selected === c.id ? 'border-primary bg-primary text-white' : 'border-border hover:bg-muted',
              )}
            >
              {c.name}
              {c.count !== undefined && <span className="ml-1.5 opacity-70">{c.count}</span>}
            </button>
          ))}
        </div>
      </PageHeader>

      {current && (
        <div className="flex items-center justify-between border-b border-border px-4 py-2">
          <p className="font-semibold">{current.name}</p>
          <div className="flex">
            <IconButton icon={Pencil} label="Rename collection" size="sm" onClick={() => setEditor({ id: current.id, name: current.name })} />
            <IconButton icon={Trash2} label="Delete collection" size="sm" onClick={() => void remove(current)} />
          </div>
        </div>
      )}

      <PostFeed
        key={selected ?? 'all'}
        queryKey={qk.bookmarks(selected)}
        path="/bookmarks"
        params={{ collectionId: selected ?? undefined }}
        emptyIcon={Bookmark}
        emptyTitle={selected ? 'Nothing in this collection yet' : 'Save posts for later'}
        emptyDescription="Tap the bookmark on any post to keep it here."
      />

      <Dialog open={editor !== null} onClose={() => setEditor(null)} title={editor?.id ? 'Rename collection' : 'New collection'} size="sm">
        <form onSubmit={save} className="space-y-4">
          <Field label="Name" error={error ?? undefined}>
            {(p) => (
              <Input {...p} value={editor?.name ?? ''} onChange={(e) => setEditor((s) => (s ? { ...s, name: e.target.value } : s))} maxLength={limits.bookmarkCollections.nameMax} autoFocus />
            )}
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setEditor(null)}>
              Cancel
            </Button>
            <Button type="submit" loading={busy} disabled={!editor?.name.trim()}>
              Save
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
