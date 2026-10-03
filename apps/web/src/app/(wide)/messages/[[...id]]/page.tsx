'use client';

import { useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import {
  ArrowLeft,
  BellOff,
  Check,
  CheckCheck,
  CornerUpLeft,
  Flag,
  Forward,
  LogOut,
  Mail,
  Mic,
  MoreHorizontal,
  Paperclip,
  Pencil,
  Search,
  Send,
  SmilePlus,
  Square,
  SquarePen,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Fragment, use, useEffect, useMemo, useRef, useState } from 'react';
import { limits } from '@app/config/limits';
import { QUICK_EMOJI, type ConversationView, type MediaView, type MessageView, type Page, type SearchResults, type UserListItem } from '@app/types';
import { LoadMore } from '@/components/feed';
import { FileAttachment, MediaImage, VideoPlayer } from '@/components/post/media';
import { Avatar, Button, Dialog, EmptyState, ErrorState, IconButton, Input, Menu, Skeleton, Spinner, Tabs, VerifiedBadges, cn } from '@/components/ui';
import { ApiError, api, errorMessage } from '@/lib/api';
import { useRequireAuth } from '@/lib/auth';
import { dayLabel, formatTime, timeAgo } from '@/lib/format';
import { flatten, qk, useInfiniteList, usePublicConfig } from '@/lib/queries';
import { queryPresence, sendTyping, upsertMessage } from '@/lib/socket';
import { kindOf, uploadFile, validateFile, waitForMedia } from '@/lib/upload';
import { useRealtime } from '@/stores/realtime';
import { confirmDialog, toast, useUi } from '@/stores/ui';

type Messages = InfiniteData<Page<MessageView>>;

function previewOf(message: MessageView | null, myId: string): string {
  if (!message) return 'No messages yet';
  if (message.deleted) return 'Message deleted';
  const prefix = message.sender?.id === myId ? 'You: ' : '';
  if (message.type === 'SYSTEM') return `${message.sender?.displayName ?? 'Someone'} ${message.content}`;
  if (message.content) return prefix + message.content;
  const label = { IMAGE: 'Photo', VIDEO: 'Video', FILE: 'File', VOICE: 'Voice message' }[message.type as 'IMAGE'] ?? 'Message';
  return prefix + label;
}

// ====================================================== new conversation ====

function NewConversationDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<UserListItem[]>([]);
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const term = q.trim();
  const results = useQuery({
    queryKey: ['dm-search', term],
    queryFn: () => api.get<SearchResults>('/search', { q: term, type: 'users', limit: 8 }),
    enabled: open && term.length >= 2,
  });
  const suggestions = useQuery({ queryKey: ['dm-suggest'], queryFn: () => api.get<UserListItem[]>('/suggestions/users', { limit: 6 }), enabled: open && term.length < 2 });
  const candidates = (term.length >= 2 ? (results.data?.users.items ?? []) : (suggestions.data ?? [])).filter((u) => !picked.some((p) => p.id === u.id));
  const isGroup = picked.length > 1;

  const start = async () => {
    setBusy(true);
    try {
      const conversation = await api.post<ConversationView>(
        '/conversations',
        isGroup ? { type: 'GROUP', title: title.trim(), userIds: picked.map((p) => p.id) } : { type: 'DIRECT', userIds: [picked[0]!.id] },
      );
      await qc.invalidateQueries({ queryKey: ['conversations'] });
      setPicked([]);
      setQ('');
      setTitle('');
      onClose();
      router.push(`/messages/${conversation.id}`);
    } catch (err) {
      toast.error(err instanceof ApiError ? (err.field('userIds') ?? err.field('title') ?? err.message) : errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="New message"
      footer={
        <Button onClick={() => void start()} loading={busy} disabled={picked.length === 0 || (isGroup && !title.trim())}>
          {isGroup ? 'Create group' : 'Chat'}
        </Button>
      }
    >
      {picked.length > 0 && (
        <ul className="mb-3 flex flex-wrap gap-1.5">
          {picked.map((user) => (
            <li key={user.id} className="flex items-center gap-1.5 rounded-full bg-primary-soft py-1 pl-1 pr-2 text-sm font-medium">
              <Avatar user={user} size={22} />
              {user.displayName}
              <button type="button" aria-label={`Remove ${user.displayName}`} onClick={() => setPicked((p) => p.filter((x) => x.id !== user.id))}>
                <X className="size-3.5" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      {isGroup && <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Group name" aria-label="Group name" maxLength={limits.group.titleMax} className="mb-3" />}
      <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search people" aria-label="Search people" autoFocus />
      <p className="mt-3 text-xs font-semibold uppercase tracking-wide text-fg-muted">{term.length >= 2 ? 'Results' : 'Suggested'}</p>
      <ul className="mt-1 min-h-40">
        {(results.isFetching || suggestions.isFetching) && candidates.length === 0 ? (
          <Spinner className="w-full py-8" />
        ) : candidates.length === 0 ? (
          <li className="py-8 text-center text-sm text-fg-muted">{term.length >= 2 ? 'No one found.' : 'Search for someone to message.'}</li>
        ) : (
          candidates.map((user) => (
            <li key={user.id}>
              <button type="button" onClick={() => setPicked((p) => [...p, user])} className="flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left hover:bg-muted">
                <Avatar user={user} size={38} />
                <span className="min-w-0">
                  <span className="flex items-center gap-1 truncate text-sm font-semibold">
                    {user.displayName} <VerifiedBadges badges={user.badges} size={14} />
                  </span>
                  <span className="block truncate text-xs text-fg-muted">@{user.username}</span>
                </span>
              </button>
            </li>
          ))
        )}
      </ul>
    </Dialog>
  );
}

// ======================================================= conversation list ==

function ConversationList({ activeId, myId }: { activeId: string | null; myId: string }) {
  const [filter, setFilter] = useState<'inbox' | 'requests'>('inbox');
  const [composing, setComposing] = useState(false);
  const [search, setSearch] = useState('');
  const counts = useQuery({ queryKey: qk.messageCounts, queryFn: () => api.get<{ unread: number; requests: number }>('/conversations/unread-count') });
  const list = useInfiniteList<ConversationView>(qk.conversations(filter), '/conversations', { filter }, { staleTime: 10_000 });
  const conversations = flatten(list.data);
  const online = useRealtime((s) => s.online);
  const term = search.trim();
  const found = useQuery({
    queryKey: ['message-search', term],
    queryFn: () => api.get<Page<MessageView>>('/messages/search', { q: term, limit: 20 }),
    enabled: term.length >= 2,
  });

  // Ask who is online among the people in view, and subscribe to changes.
  const partnerIds = useMemo(
    () => [...new Set(conversations.flatMap((c) => (c.type === 'DIRECT' ? c.members.filter((m) => m.user.id !== myId).map((m) => m.user.id) : [])))],
    [conversations, myId],
  );
  useEffect(() => {
    queryPresence(partnerIds);
  }, [partnerIds.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between px-4 pb-1 pt-3">
        <h1 className="font-display text-xl font-semibold">Messages</h1>
        <IconButton icon={SquarePen} label="New message" onClick={() => setComposing(true)} />
      </div>
      <div className="relative px-4 pb-2">
        <Search className="pointer-events-none absolute left-7 top-1/2 size-4 -translate-y-[calc(50%+4px)] text-fg-muted" aria-hidden />
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search messages"
          aria-label="Search messages"
          className="h-10 w-full rounded-full bg-muted pl-10 pr-4 text-sm focus:bg-surface focus:outline-2 focus:outline-primary"
        />
      </div>

      {term.length >= 2 ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          {found.isLoading ? (
            <Spinner className="w-full py-10" />
          ) : (found.data?.items ?? []).length === 0 ? (
            <p className="px-4 py-10 text-center text-sm text-fg-muted">No messages match “{term}”.</p>
          ) : (
            <ul>
              {found.data!.items.map((m) => (
                <li key={m.id}>
                  <Link href={`/messages/${m.conversationId}`} onClick={() => setSearch('')} className="block border-b border-border px-4 py-3 hover:bg-muted">
                    <span className="flex items-center justify-between text-sm">
                      <span className="font-semibold">{m.sender?.displayName ?? 'Deleted account'}</span>
                      <span className="text-xs text-fg-muted">{timeAgo(m.createdAt)}</span>
                    </span>
                    <span className="mt-0.5 line-clamp-2 text-sm text-fg-muted">{m.content}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <>
          <Tabs
            label="Message folders"
            value={filter}
            onChange={setFilter}
            tabs={[
              { value: 'inbox', label: 'Inbox', count: counts.data?.unread },
              { value: 'requests', label: 'Requests', count: counts.data?.requests },
            ]}
          />
          <div className="min-h-0 flex-1 overflow-y-auto">
            {list.isLoading ? (
              <div aria-busy="true">
                {[0, 1, 2, 3].map((i) => (
                  <div key={i} className="flex items-center gap-3 px-4 py-3">
                    <Skeleton className="size-12 rounded-full" />
                    <div className="flex-1 space-y-2">
                      <Skeleton className="h-3.5 w-32" />
                      <Skeleton className="h-3 w-48" />
                    </div>
                  </div>
                ))}
              </div>
            ) : list.isError ? (
              <ErrorState message={errorMessage(list.error)} onRetry={() => void list.refetch()} />
            ) : conversations.length === 0 ? (
              <EmptyState
                icon={Mail}
                title={filter === 'requests' ? 'No message requests' : 'No conversations yet'}
                description={filter === 'requests' ? 'Messages from people you don’t follow appear here first.' : 'Start a chat with someone you follow.'}
                action={filter === 'inbox' ? <Button onClick={() => setComposing(true)}>New message</Button> : undefined}
              />
            ) : (
              <ul>
                {conversations.map((c) => {
                  const other = c.type === 'DIRECT' ? c.members.find((m) => m.user.id !== myId)?.user : undefined;
                  const isOnline = other ? online[other.id] : false;
                  return (
                    <li key={c.id}>
                      <Link
                        href={`/messages/${c.id}`}
                        aria-current={c.id === activeId ? 'page' : undefined}
                        className={cn('flex items-center gap-3 px-4 py-3 transition-colors hover:bg-muted', c.id === activeId && 'bg-primary-soft/60')}
                      >
                        <span className="relative shrink-0">
                          {other ? (
                            <Avatar user={other} size={48} />
                          ) : (
                            <span className="inline-flex size-12 items-center justify-center rounded-full bg-accent-soft text-accent">
                              <Users className="size-5" aria-hidden />
                            </span>
                          )}
                          {isOnline && <span className="absolute bottom-0 right-0 size-3.5 rounded-full border-2 border-bg bg-success" aria-label="Online" />}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center justify-between gap-2">
                            <span className={cn('flex min-w-0 items-center gap-1 truncate', c.unreadCount > 0 ? 'font-bold' : 'font-semibold')}>
                              <span className="truncate">{c.title}</span>
                              {other && <VerifiedBadges badges={other.badges} size={14} />}
                              {c.muted && <BellOff className="size-3.5 shrink-0 text-fg-muted" aria-label="Muted" />}
                            </span>
                            {c.lastMessageAt && <span className="shrink-0 text-xs text-fg-muted">{timeAgo(c.lastMessageAt)}</span>}
                          </span>
                          <span className="flex items-center justify-between gap-2">
                            <span className={cn('truncate text-sm', c.unreadCount > 0 ? 'font-medium text-fg' : 'text-fg-muted')}>{previewOf(c.lastMessage, myId)}</span>
                            {c.unreadCount > 0 && (
                              <span className="inline-flex min-w-5 shrink-0 items-center justify-center rounded-full bg-primary px-1.5 text-xs font-bold leading-5 text-white">
                                {c.unreadCount > 99 ? '99+' : c.unreadCount}
                              </span>
                            )}
                          </span>
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
            <LoadMore onVisible={() => void list.fetchNextPage()} loading={list.isFetchingNextPage} hasMore={Boolean(list.hasNextPage)} />
          </div>
        </>
      )}
      <NewConversationDialog open={composing} onClose={() => setComposing(false)} />
    </div>
  );
}

// ================================================================= bubbles ==

function Receipt({ receipt }: { receipt: MessageView['receipt'] }) {
  if (!receipt) return null;
  if (receipt === 'READ') return <CheckCheck className="size-3.5 text-accent" aria-label="Read" />;
  if (receipt === 'DELIVERED') return <CheckCheck className="size-3.5" aria-label="Delivered" />;
  return <Check className="size-3.5" aria-label="Sent" />;
}

function MessageMedia({ media }: { media: MediaView[] }) {
  if (media.length === 0) return null;
  return (
    <div className="mb-1 space-y-1">
      {media.map((item) =>
        item.kind === 'IMAGE' || item.kind === 'GIF' ? (
          <a key={item.id} href={item.url ?? undefined} target="_blank" rel="noopener noreferrer" className="block max-w-64 overflow-hidden rounded-xl">
            <MediaImage media={item} sizes="260px" className="max-h-72" />
          </a>
        ) : item.kind === 'VIDEO' ? (
          <VideoPlayer key={item.id} media={item} className="max-h-72 max-w-64 overflow-hidden rounded-xl" />
        ) : (
          <FileAttachment key={item.id} media={item} />
        ),
      )}
    </div>
  );
}

function Bubble({
  message,
  mine,
  isGroup,
  showSender,
  pending,
  onReply,
  onEdit,
  onForward,
}: {
  message: MessageView;
  mine: boolean;
  isGroup: boolean;
  showSender: boolean;
  pending: boolean;
  onReply: () => void;
  onEdit: () => void;
  onForward: () => void;
}) {
  const openReport = useUi((s) => s.openReport);
  const [picking, setPicking] = useState(false);

  if (message.type === 'SYSTEM') {
    return (
      <li className="my-2 text-center text-xs text-fg-muted">
        {message.sender?.displayName ?? 'Someone'} {message.content}
      </li>
    );
  }

  const react = async (emoji: string | null) => {
    setPicking(false);
    try {
      await (emoji ? api.put(`/messages/${message.id}/reaction`, { emoji }) : api.delete(`/messages/${message.id}/reaction`));
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const remove = async () => {
    if (!(await confirmDialog({ title: 'Delete this message for everyone?', confirmLabel: 'Delete', destructive: true }))) return;
    try {
      await api.delete(`/messages/${message.id}`);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const mineReaction = message.reactions.find((r) => r.mine)?.emoji ?? null;
  const editable = mine && !message.deleted && message.type === 'TEXT' && Date.now() - new Date(message.createdAt).getTime() < limits.message.editWindowMinutes * 60_000;

  return (
    <li className={cn('group flex items-end gap-2 py-0.5', mine ? 'flex-row-reverse' : 'flex-row')}>
      {!mine && isGroup && <span className="w-7 shrink-0">{showSender && message.sender && <Avatar user={message.sender} size={28} />}</span>}
      <div className={cn('flex min-w-0 max-w-[78%] flex-col', mine ? 'items-end' : 'items-start')}>
        {showSender && !mine && isGroup && <span className="mb-0.5 px-1 text-xs font-semibold text-fg-muted">{message.sender?.displayName ?? 'Deleted account'}</span>}
        <div
          className={cn(
            // max-w-full: a long unbroken word must wrap inside the bubble, not widen it.
            'relative max-w-full rounded-2xl px-3.5 py-2 text-[15px] leading-snug',
            message.deleted ? 'border border-border italic text-fg-muted' : mine ? 'rounded-br-md bg-primary text-white' : 'rounded-bl-md bg-muted',
            pending && 'opacity-60',
          )}
        >
          {message.deleted ? (
            'This message was deleted'
          ) : (
            <>
              {message.forwarded && (
                <span className={cn('mb-0.5 flex items-center gap-1 text-xs', mine ? 'text-white/75' : 'text-fg-muted')}>
                  <Forward className="size-3" aria-hidden /> Forwarded
                </span>
              )}
              {message.type === 'STORY_REPLY' && <span className={cn('mb-0.5 block text-xs', mine ? 'text-white/75' : 'text-fg-muted')}>Replied to a story</span>}
              {message.replyTo && (
                <span className={cn('mb-1 block rounded-lg border-l-2 px-2 py-1 text-xs', mine ? 'border-white/60 bg-white/15' : 'border-primary bg-surface')}>
                  <span className="block font-semibold">{message.replyTo.senderName}</span>
                  <span className="line-clamp-2 opacity-85">{message.replyTo.excerpt}</span>
                </span>
              )}
              <MessageMedia media={message.media} />
              {message.content && (
                <span className="whitespace-pre-wrap [overflow-wrap:anywhere]" dir="auto">
                  {message.content}
                </span>
              )}
            </>
          )}
          {message.reactions.length > 0 && (
            <span className={cn('absolute -bottom-3 flex gap-0.5 rounded-full border border-border bg-surface px-1.5 py-0.5 text-xs text-fg shadow-sm', mine ? 'right-2' : 'left-2')}>
              {message.reactions.map((r) => (
                <span key={r.emoji}>
                  {r.emoji}
                  {r.count > 1 && <span className="ml-0.5 tabular-nums">{r.count}</span>}
                </span>
              ))}
            </span>
          )}
        </div>
        <span className={cn('mt-0.5 flex items-center gap-1 px-1 text-[11px] text-fg-muted', message.reactions.length > 0 && 'mt-3.5')}>
          <time dateTime={message.createdAt}>{formatTime(message.createdAt)}</time>
          {message.editedAt && !message.deleted && <span>· edited</span>}
          {mine && !message.deleted && (pending ? <span>· sending…</span> : <Receipt receipt={message.receipt} />)}
        </span>
      </div>

      {!message.deleted && !pending && (
        <div className="relative flex items-center opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
          <IconButton icon={SmilePlus} label="React" size="sm" aria-expanded={picking} onClick={() => setPicking((v) => !v)} />
          <IconButton icon={CornerUpLeft} label="Reply" size="sm" onClick={onReply} />
          <Menu
            trigger={MoreHorizontal}
            label="Message actions"
            align={mine ? 'right' : 'left'}
            items={[
              { label: 'Forward', icon: Forward, onSelect: onForward },
              { label: 'Edit', icon: Pencil, onSelect: onEdit, hidden: !editable },
              { label: 'Report', icon: Flag, onSelect: () => openReport({ targetType: 'MESSAGE', targetId: message.id, label: 'message' }), hidden: mine },
              { label: 'Delete for everyone', icon: Trash2, destructive: true, onSelect: () => void remove(), hidden: !mine },
            ]}
          />
          {picking && (
            <div role="group" aria-label="Reactions" className={cn('absolute bottom-9 z-30 flex gap-0.5 rounded-full border border-border bg-surface p-1 shadow-pop', mine ? 'right-0' : 'left-0')}>
              {QUICK_EMOJI.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  aria-label={`React with ${emoji}`}
                  aria-pressed={mineReaction === emoji}
                  onClick={() => void react(mineReaction === emoji ? null : emoji)}
                  className={cn('inline-flex size-8 items-center justify-center rounded-full text-lg hover:scale-125', mineReaction === emoji && 'bg-primary-soft')}
                >
                  {emoji}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </li>
  );
}

// ================================================================== thread ==

interface PendingAttachment {
  localId: string;
  name: string;
  state: 'uploading' | 'ready' | 'error';
  mediaId: string | null;
}

function ForwardDialog({ message, myId, onClose }: { message: MessageView | null; myId: string; onClose: () => void }) {
  const list = useInfiniteList<ConversationView>(qk.conversations('inbox'), '/conversations', { filter: 'inbox' }, { enabled: message !== null });
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const send = async () => {
    if (!message) return;
    setBusy(true);
    try {
      await api.post(`/messages/${message.id}/forward`, { conversationIds: selected });
      toast.success('Message forwarded.');
      setSelected([]);
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={message !== null}
      onClose={onClose}
      title="Forward to…"
      footer={
        <Button onClick={() => void send()} loading={busy} disabled={selected.length === 0}>
          Forward
        </Button>
      }
    >
      <ul>
        {flatten(list.data)
          .filter((c) => c.id !== message?.conversationId)
          .map((c) => {
            const other = c.type === 'DIRECT' ? c.members.find((m) => m.user.id !== myId)?.user : undefined;
            const checked = selected.includes(c.id);
            return (
              <li key={c.id}>
                <label className="flex cursor-pointer items-center gap-3 rounded-xl px-2 py-2 hover:bg-muted">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => setSelected((s) => (checked ? s.filter((id) => id !== c.id) : [...s, c.id].slice(0, 10)))}
                    className="size-4 accent-(--primary)"
                  />
                  {other ? <Avatar user={other} size={36} /> : <span className="inline-flex size-9 items-center justify-center rounded-full bg-accent-soft text-accent"><Users className="size-4" aria-hidden /></span>}
                  <span className="truncate font-medium">{c.title}</span>
                </label>
              </li>
            );
          })}
      </ul>
    </Dialog>
  );
}

function Thread({ conversationId, myId }: { conversationId: string; myId: string }) {
  const qc = useQueryClient();
  const router = useRouter();
  const conversation = useQuery({ queryKey: qk.conversation(conversationId), queryFn: () => api.get<ConversationView>(`/conversations/${conversationId}`), retry: false });
  const messages = useInfiniteList<MessageView>(qk.messages(conversationId), `/conversations/${conversationId}/messages`, { limit: 30 }, { enabled: conversation.isSuccess, staleTime: 0 });
  const items = flatten(messages.data);
  const typing = useRealtime((s) => s.typing[conversationId]);
  const online = useRealtime((s) => s.online);

  const [text, setText] = useState('');
  const [replyTo, setReplyTo] = useState<MessageView | null>(null);
  const [editing, setEditing] = useState<MessageView | null>(null);
  const [forwarding, setForwarding] = useState<MessageView | null>(null);
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  const [pendingIds, setPendingIds] = useState<Set<string>>(new Set());
  const [recording, setRecording] = useState(false);
  const documentsAllowed = usePublicConfig().data?.features.fileAttachments !== false;
  const recorder = useRef<MediaRecorder | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const data = conversation.data;
  const others = data?.members.filter((m) => m.user.id !== myId) ?? [];
  const partner = data?.type === 'DIRECT' ? others[0]?.user : undefined;
  const latestId = items[0]?.id;

  // Opening the thread, and every new message while it is open, marks it read.
  useEffect(() => {
    if (!data || !latestId || document.visibilityState !== 'visible') return;
    const last = items[0];
    if (last && last.sender?.id === myId && data.unreadCount === 0) return;
    api
      .post(`/conversations/${conversationId}/read`)
      .then(() => {
        void qc.invalidateQueries({ queryKey: qk.messageCounts });
        void qc.invalidateQueries({ queryKey: ['conversations'] });
      })
      .catch(() => undefined);
  }, [latestId, conversationId, Boolean(data)]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (partner) queryPresence([partner.id]);
  }, [partner?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => sendTyping(conversationId, false), [conversationId]);

  if (conversation.isLoading) return <Spinner className="size-full" />;
  if (conversation.isError || !data) {
    return (
      <EmptyState
        icon={Mail}
        title="Conversation not found"
        description="It may have been removed, or you are no longer a member."
        action={
          <Link href="/messages" className="font-semibold text-primary">
            Back to messages
          </Link>
        }
      />
    );
  }

  const isRequest = data.myStatus === 'REQUEST';
  const typingNames = Object.keys(typing ?? {})
    .filter((id) => id !== myId)
    .map((id) => data.members.find((m) => m.user.id === id)?.user.displayName.split(' ')[0])
    .filter(Boolean);

  const addFiles = (files: FileList | File[] | null) => {
    if (!files) return;
    for (const file of [...files].slice(0, limits.message.maxMedia - attachments.length)) {
      const check = validateFile(file, ['IMAGE', 'GIF', 'VIDEO', 'FILE', 'AUDIO']);
      if ('error' in check) {
        toast.error(check.error);
        continue;
      }
      const localId = crypto.randomUUID();
      setAttachments((list) => [...list, { localId, name: file.name, state: 'uploading', mediaId: null }]);
      const update = (change: Partial<PendingAttachment>) => setAttachments((list) => list.map((a) => (a.localId === localId ? { ...a, ...change } : a)));
      // Wait until processing finishes so the recipient never sees a placeholder.
      uploadFile(file, { purpose: 'MESSAGE', kind: check.kind })
        .then((media) => waitForMedia(media.id, 5 * 60_000))
        .then((media) => (media.status === 'READY' ? update({ state: 'ready', mediaId: media.id }) : update({ state: 'error' })))
        .catch(() => update({ state: 'error' }));
    }
    if (fileRef.current) fileRef.current.value = '';
  };

  const toggleRecording = async () => {
    if (recording) {
      recorder.current?.stop();
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = ['audio/webm', 'audio/mp4', 'audio/ogg'].find((t) => MediaRecorder.isTypeSupported(t));
      if (!mimeType) throw new Error('unsupported');
      const chunks: Blob[] = [];
      const rec = new MediaRecorder(stream, { mimeType });
      rec.ondataavailable = (e) => e.data.size > 0 && chunks.push(e.data);
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        setRecording(false);
        const base = mimeType.split(';')[0]!;
        const file = new File(chunks, `voice-message.${base === 'audio/mp4' ? 'm4a' : base === 'audio/ogg' ? 'ogg' : 'weba'}`, { type: base });
        if (kindOf(file) === 'AUDIO') addFiles([file]);
      };
      recorder.current = rec;
      rec.start();
      setRecording(true);
    } catch {
      toast.error('Could not access the microphone.');
    }
  };

  const send = async () => {
    const content = text.trim();
    if (editing) {
      if (!content) return;
      try {
        await api.patch(`/messages/${editing.id}`, { content });
        setEditing(null);
        setText('');
      } catch (err) {
        toast.error(errorMessage(err));
      }
      return;
    }
    const mediaIds = attachments.flatMap((a) => (a.mediaId ? [a.mediaId] : []));
    if (!content && mediaIds.length === 0) return;
    if (attachments.some((a) => a.state === 'uploading')) return toast.info('Wait for the attachment to finish uploading.');

    const clientId = crypto.randomUUID();
    const reply = replyTo;
    setText('');
    setReplyTo(null);
    setAttachments([]);
    sendTyping(conversationId, false);

    // Text-only messages appear instantly; the server copy replaces this one.
    if (mediaIds.length === 0) {
      setPendingIds((s) => new Set(s).add(clientId));
      upsertMessage(qc, {
        id: `pending-${clientId}`,
        conversationId,
        sender: data.members.find((m) => m.user.id === myId)?.user ?? null,
        type: 'TEXT',
        content,
        media: [],
        replyTo: reply ? { id: reply.id, senderName: reply.sender?.displayName ?? '', excerpt: reply.content.slice(0, 80) } : null,
        forwarded: false,
        storyId: null,
        reactions: [],
        clientId,
        createdAt: new Date().toISOString(),
        editedAt: null,
        deleted: false,
        receipt: 'SENT',
      });
    }
    try {
      const sent = await api.post<MessageView>(`/conversations/${conversationId}/messages`, { content, mediaIds, replyToId: reply?.id, clientId });
      upsertMessage(qc, sent);
      void qc.invalidateQueries({ queryKey: ['conversations'] });
    } catch (err) {
      qc.setQueryData<Messages>(qk.messages(conversationId), (cache) =>
        cache ? { ...cache, pages: cache.pages.map((p) => ({ ...p, items: p.items.filter((m) => m.clientId !== clientId) })) } : cache,
      );
      setText(content);
      toast.error(err instanceof ApiError && err.code === 'CONTACT_NOT_VERIFIED' ? 'Verify your email or mobile number to send messages.' : errorMessage(err));
    } finally {
      setPendingIds((s) => {
        const next = new Set(s);
        next.delete(clientId);
        return next;
      });
    }
  };

  const respond = async (accept: boolean) => {
    try {
      await api.post(`/conversations/${conversationId}/${accept ? 'accept' : 'decline'}`);
      await Promise.all([qc.invalidateQueries({ queryKey: ['conversations'] }), qc.invalidateQueries({ queryKey: qk.messageCounts })]);
      if (accept) await conversation.refetch();
      else router.replace('/messages');
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const leave = async () => {
    if (!(await confirmDialog({ title: data.type === 'GROUP' ? 'Leave this group?' : 'Leave this conversation?', confirmLabel: 'Leave', destructive: true }))) return;
    try {
      await api.post(`/conversations/${conversationId}/leave`);
      await qc.invalidateQueries({ queryKey: ['conversations'] });
      router.replace('/messages');
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const toggleMute = async () => {
    try {
      const updated = await api.patch<ConversationView>(`/conversations/${conversationId}`, { muted: !data.muted });
      qc.setQueryData(qk.conversation(conversationId), updated);
      void qc.invalidateQueries({ queryKey: ['conversations'] });
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-3 border-b border-border px-3 py-2.5">
        <Link href="/messages" aria-label="Back to conversations" className="inline-flex size-9 items-center justify-center rounded-full hover:bg-muted md:hidden">
          <ArrowLeft className="size-5" aria-hidden />
        </Link>
        {partner ? (
          <Link href={`/profile/${partner.username}`} className="rounded-full" aria-label={`${partner.displayName}’s profile`}>
            <Avatar user={partner} size={40} />
          </Link>
        ) : (
          <span className="inline-flex size-10 items-center justify-center rounded-full bg-accent-soft text-accent">
            <Users className="size-5" aria-hidden />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <h2 className="flex items-center gap-1 truncate font-semibold">
            <span className="truncate">{data.title}</span>
            {partner && <VerifiedBadges badges={partner.badges} />}
          </h2>
          <p className="truncate text-xs text-fg-muted" aria-live="polite">
            {typingNames.length > 0
              ? `${typingNames.join(', ')} ${typingNames.length === 1 ? 'is' : 'are'} typing…`
              : partner
                ? online[partner.id]
                  ? 'Online'
                  : `@${partner.username}`
                : `${data.members.length} members`}
          </p>
        </div>
        <Menu
          trigger={MoreHorizontal}
          label="Conversation actions"
          items={[
            { label: data.muted ? 'Unmute notifications' : 'Mute notifications', icon: BellOff, onSelect: () => void toggleMute() },
            { label: data.type === 'GROUP' ? 'Leave group' : 'Leave conversation', icon: LogOut, destructive: true, onSelect: () => void leave() },
          ]}
        />
      </header>

      {/* column-reverse keeps the view pinned to the newest message and makes
          loading older pages at the top not shift what is on screen */}
      <div className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto px-3 py-3" role="log" aria-label="Messages" aria-live="polite">
        <ul className="flex flex-col-reverse">
          {items.map((message, index) => {
            const older = items[index + 1];
            const newDay = !older || dayLabel(older.createdAt) !== dayLabel(message.createdAt);
            const showSender = !older || older.sender?.id !== message.sender?.id || newDay || older.type === 'SYSTEM';
            return (
              <Fragment key={message.id}>
                <Bubble
                  message={message}
                  mine={message.sender?.id === myId}
                  isGroup={data.type === 'GROUP'}
                  showSender={showSender}
                  pending={Boolean(message.clientId && pendingIds.has(message.clientId) && message.id.startsWith('pending-'))}
                  onReply={() => {
                    setReplyTo(message);
                    inputRef.current?.focus();
                  }}
                  onEdit={() => {
                    setEditing(message);
                    setText(message.content);
                    inputRef.current?.focus();
                  }}
                  onForward={() => setForwarding(message)}
                />
                {newDay && (
                  <li className="my-3 text-center text-xs font-medium text-fg-muted" aria-label={dayLabel(message.createdAt)}>
                    <span className="rounded-full bg-muted px-3 py-1">{dayLabel(message.createdAt)}</span>
                  </li>
                )}
              </Fragment>
            );
          })}
        </ul>
        {messages.isLoading && <Spinner className="py-6" />}
        {messages.isError && <ErrorState message={errorMessage(messages.error)} onRetry={() => void messages.refetch()} />}
        {!messages.isLoading && items.length === 0 && <p className="py-10 text-center text-sm text-fg-muted">No messages yet. Say hello!</p>}
        <LoadMore onVisible={() => void messages.fetchNextPage()} loading={messages.isFetchingNextPage} hasMore={Boolean(messages.hasNextPage)} />
      </div>

      {isRequest ? (
        <div className="border-t border-border bg-primary-soft/50 p-4 text-center">
          <p className="text-sm">
            <strong>{data.title}</strong> wants to message you. They will not know you have seen this until you accept.
          </p>
          <div className="mt-3 flex justify-center gap-2">
            <Button onClick={() => void respond(true)}>Accept</Button>
            <Button variant="outline" onClick={() => void respond(false)}>
              Decline
            </Button>
          </div>
        </div>
      ) : (
        <div className="safe-bottom border-t border-border p-2.5">
          {(replyTo || editing) && (
            <div className="mb-2 flex items-center justify-between gap-2 rounded-xl border-l-2 border-primary bg-muted px-3 py-1.5 text-sm">
              <span className="min-w-0">
                <span className="block text-xs font-semibold text-primary">{editing ? 'Editing message' : `Replying to ${replyTo?.sender?.displayName ?? ''}`}</span>
                <span className="block truncate text-fg-muted">{(editing ?? replyTo)?.content || 'Attachment'}</span>
              </span>
              <IconButton
                icon={X}
                label="Cancel"
                size="sm"
                onClick={() => {
                  setReplyTo(null);
                  if (editing) setText('');
                  setEditing(null);
                }}
              />
            </div>
          )}
          {attachments.length > 0 && (
            <ul className="mb-2 flex flex-wrap gap-1.5">
              {attachments.map((a) => (
                <li key={a.localId} className={cn('flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs', a.state === 'error' ? 'border-danger text-danger' : 'border-border')}>
                  {a.state === 'uploading' && <Spinner className="[&>svg]:size-3" label="Uploading" />}
                  <span className="max-w-40 truncate">{a.state === 'error' ? `${a.name} failed` : a.name}</span>
                  <button type="button" aria-label={`Remove ${a.name}`} onClick={() => setAttachments((list) => list.filter((x) => x.localId !== a.localId))}>
                    <X className="size-3" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <form
            className="flex items-end gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <input
              ref={fileRef}
              type="file"
              hidden
              multiple
              onChange={(e) => addFiles(e.target.files)}
              // Documents are only offered where the server can scan them for malware.
              accept={documentsAllowed ? 'image/*,video/mp4,video/quicktime,video/webm,application/pdf,text/plain,.zip,.docx,.xlsx' : 'image/*,video/mp4,video/quicktime,video/webm'}
            />
            {!editing && <IconButton icon={Paperclip} label={documentsAllowed ? 'Attach a file' : 'Attach a photo or video'} onClick={() => fileRef.current?.click()} />}
            {!editing && <IconButton icon={recording ? Square : Mic} label={recording ? 'Stop recording' : 'Record a voice message'} className={recording ? 'text-danger' : undefined} onClick={() => void toggleRecording()} />}
            <textarea
              ref={inputRef}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                sendTyping(conversationId, e.target.value.length > 0);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void send();
                }
              }}
              onBlur={() => sendTyping(conversationId, false)}
              rows={Math.min(5, Math.max(1, text.split('\n').length))}
              maxLength={limits.message.maxLength}
              dir="auto"
              placeholder={recording ? 'Recording…' : 'Message'}
              aria-label="Message"
              className="max-h-36 min-h-10 flex-1 resize-none rounded-2xl border border-border bg-muted px-3.5 py-2 text-[15px] focus:border-primary focus:bg-surface focus:outline-none"
            />
            <button
              type="submit"
              aria-label={editing ? 'Save edit' : 'Send message'}
              disabled={!text.trim() && !attachments.some((a) => a.state === 'ready')}
              className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-primary text-white transition-opacity disabled:opacity-40"
            >
              {editing ? <Check className="size-5" aria-hidden /> : <Send className="size-5" aria-hidden />}
            </button>
          </form>
        </div>
      )}
      <ForwardDialog message={forwarding} myId={myId} onClose={() => setForwarding(null)} />
    </div>
  );
}

// ==================================================================== page ==

export default function MessagesPage({ params }: { params: Promise<{ id?: string[] }> }) {
  const { id } = use(params);
  const conversationId = id?.[0] ?? null;
  const me = useRequireAuth();
  if (!me) return null;

  return (
    <div className="flex h-dvh md:border-r md:border-border">
      <section aria-label="Conversations" className={cn('w-full shrink-0 border-border md:w-[340px] md:border-r', conversationId ? 'hidden md:block' : 'pb-14 md:pb-0')}>
        <ConversationList activeId={conversationId} myId={me.id} />
      </section>
      <section aria-label="Conversation" className={cn('min-w-0 flex-1', !conversationId && 'hidden md:block')}>
        {conversationId ? (
          <Thread key={conversationId} conversationId={conversationId} myId={me.id} />
        ) : (
          <div className="flex h-full items-center justify-center">
            <EmptyState icon={Mail} title="Your messages" description="Pick a conversation, or start a new one." />
          </div>
        )}
      </section>
    </div>
  );
}
