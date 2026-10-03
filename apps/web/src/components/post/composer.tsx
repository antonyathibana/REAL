'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BarChart3, Clapperboard, EyeOff, Globe2, ImagePlus, Lock, Plus, Users, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { limits } from '@app/config/limits';
import { tokenize, type PostView, type PostVisibility, type SearchResults, type UserListItem } from '@app/types';
import { features } from '@/lib/features';
import { ApiError, api, errorMessage } from '@/lib/api';
import { prependToList, qk, updatePostEverywhere, useMe } from '@/lib/queries';
import { uploadFile, validateFile } from '@/lib/upload';
import { toast } from '@/stores/ui';
import { Avatar, Button, IconButton, VerifiedBadges, cn } from '../ui';

interface Attachment {
  localId: string;
  file: File;
  previewUrl: string;
  kind: 'IMAGE' | 'GIF' | 'VIDEO';
  progress: number;
  mediaId: string | null;
  state: 'uploading' | 'done' | 'error';
  error?: string;
}

const VISIBILITY: { value: PostVisibility; label: string; icon: typeof Globe2 }[] = [
  { value: 'PUBLIC', label: 'Everyone', icon: Globe2 },
  { value: 'FOLLOWERS', label: 'Followers', icon: Users },
  { value: 'ONLY_ME', label: 'Only me', icon: Lock },
];

const POLL_DURATIONS = [
  { hours: 6, label: '6 hours' },
  { hours: 24, label: '1 day' },
  { hours: 72, label: '3 days' },
  { hours: 168, label: '7 days' },
];

/** The `@word` being typed immediately before the caret, if any. */
function activeMention(text: string, caret: number): { query: string; start: number } | null {
  const before = text.slice(0, caret);
  const match = /(^|[^a-zA-Z0-9_@.])@([a-zA-Z0-9_]{1,24})$/.exec(before);
  return match ? { query: match[2]!, start: caret - match[2]!.length - 1 } : null;
}

function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return debounced;
}

export interface ComposerProps {
  /** Quote this post. */
  quote?: PostView | null;
  /** Edit this post instead of creating one. */
  editing?: PostView | null;
  onDone?: (post: PostView) => void;
  autoFocus?: boolean;
  placeholder?: string;
  /** Render without the avatar gutter (used inside the modal). */
  compact?: boolean;
}

/**
 * The content composer: live #hashtag / @mention / link highlighting, mention
 * autocomplete, direct-to-storage media upload with progress, polls, audience
 * selection and a sensitive-content flag.
 */
export function Composer({ quote, editing, onDone, autoFocus, placeholder, compact }: ComposerProps) {
  const me = useMe().data;
  const qc = useQueryClient();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const [text, setText] = useState(editing?.content ?? '');
  const [caret, setCaret] = useState(0);
  const [visibility, setVisibility] = useState<PostVisibility>(editing?.visibility ?? 'PUBLIC');
  const [sensitive, setSensitive] = useState(editing?.isSensitive ?? false);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [poll, setPoll] = useState<{ options: string[]; durationHours: number } | null>(null);
  const [asReel, setAsReel] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);

  const remaining = limits.post.maxLength - [...text].length;
  const tokens = useMemo(() => tokenize(text), [text]);

  // Grow with the content.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 420)}px`;
  }, [text]);

  // Free the object URLs of previews when the composer goes away.
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;
  useEffect(() => () => attachmentsRef.current.forEach((a) => URL.revokeObjectURL(a.previewUrl)), []);

  // ---- mention autocomplete ------------------------------------------------
  const mention = activeMention(text, caret);
  const mentionQuery = useDebounced(mention?.query ?? '', 180);
  const suggestions = useQuery({
    queryKey: ['mention-suggest', mentionQuery],
    queryFn: () => api.get<SearchResults>('/search', { q: mentionQuery, type: 'users', limit: 5 }),
    enabled: mentionQuery.length >= 1 && mention !== null,
    staleTime: 60_000,
  });
  const candidates: UserListItem[] = mention ? (suggestions.data?.users.items ?? []) : [];

  const pickMention = (user: UserListItem) => {
    if (!mention) return;
    const next = `${text.slice(0, mention.start)}@${user.username} ${text.slice(caret)}`;
    const position = mention.start + user.username.length + 2;
    setText(next);
    setMentionIndex(0);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(position, position);
      setCaret(position);
    });
  };

  // ---- attachments ---------------------------------------------------------
  const patch = (localId: string, change: Partial<Attachment>) =>
    setAttachments((list) => list.map((a) => (a.localId === localId ? { ...a, ...change } : a)));

  const addFiles = (files: FileList | null) => {
    if (!files) return;
    const room = limits.post.maxMedia - attachments.length;
    const chosen = [...files].slice(0, Math.max(0, room));
    if (files.length > room) toast.info(`You can attach up to ${limits.post.maxMedia} files.`);

    for (const file of chosen) {
      const check = validateFile(file, ['IMAGE', 'GIF', 'VIDEO']);
      if ('error' in check) {
        toast.error(check.error);
        continue;
      }
      const localId = crypto.randomUUID();
      const kind = check.kind as Attachment['kind'];
      setAttachments((list) => [...list, { localId, file, previewUrl: URL.createObjectURL(file), kind, progress: 0, mediaId: null, state: 'uploading' }]);
      setPoll(null);
      uploadFile(file, { purpose: 'POST', kind, onProgress: (progress) => patch(localId, { progress }) })
        .then((media) => patch(localId, { mediaId: media.id, state: 'done', progress: 1 }))
        .catch((err: unknown) => patch(localId, { state: 'error', error: errorMessage(err) }));
    }
    if (fileRef.current) fileRef.current.value = '';
  };

  const removeAttachment = (attachment: Attachment) => {
    URL.revokeObjectURL(attachment.previewUrl);
    setAttachments((list) => list.filter((a) => a.localId !== attachment.localId));
    if (attachment.mediaId) api.delete(`/media/${attachment.mediaId}`).catch(() => undefined);
  };

  const uploading = attachments.some((a) => a.state === 'uploading');
  const failed = attachments.some((a) => a.state === 'error');
  const singleVideo = attachments.length === 1 && attachments[0]!.kind === 'VIDEO';
  const pollValid = !poll || (poll.options.filter((o) => o.trim()).length >= limits.poll.minOptions && text.trim().length > 0);
  const hasBody = text.trim().length > 0 || attachments.length > 0 || Boolean(quote);
  const canSubmit = hasBody && remaining >= 0 && !uploading && !failed && pollValid && !submitting;

  // ---- submit --------------------------------------------------------------
  const submit = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);
    try {
      let post: PostView;
      if (editing) {
        post = await api.patch<PostView>(`/posts/${editing.id}`, {
          ...(text !== editing.content ? { content: text } : {}),
          ...(visibility !== editing.visibility ? { visibility } : {}),
          ...(sensitive !== editing.isSensitive ? { isSensitive: sensitive } : {}),
        });
        updatePostEverywhere(qc, post.id, () => post);
        toast.success('Post updated.');
      } else {
        post = await api.post<PostView>('/posts', {
          content: text,
          visibility,
          mediaIds: attachments.flatMap((a) => (a.mediaId ? [a.mediaId] : [])),
          poll: poll ? { options: poll.options.map((o) => o.trim()).filter(Boolean), durationHours: poll.durationHours } : undefined,
          quotedPostId: quote?.id,
          isSensitive: sensitive,
          asReel: asReel && singleVideo,
        });
        // Show it at the top of the feeds straight away.
        for (const mode of ['for-you', 'following']) prependToList(qc, qk.feed(mode), post);
        if (me) prependToList(qc, qk.profilePosts(me.username, 'posts'), post);
        if (quote) updatePostEverywhere(qc, quote.id, (p) => ({ ...p, counts: { ...p.counts, quotes: p.counts.quotes + 1 } }));
        toast.success(post.status === 'PROCESSING' ? 'Posted. We will publish it when your media is ready.' : post.status === 'HELD' ? 'Your post is being reviewed before it goes live.' : 'Posted.');
      }
      attachments.forEach((a) => URL.revokeObjectURL(a.previewUrl));
      setText('');
      setAttachments([]);
      setPoll(null);
      setSensitive(false);
      setAsReel(false);
      onDone?.(post);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'CONTACT_NOT_VERIFIED') setError('Verify your email or mobile number before posting.');
      else setError(err instanceof ApiError ? (err.field('content') ?? err.field('mediaIds') ?? err.field('poll') ?? err.message) : errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (candidates.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        return setMentionIndex((i) => (i + 1) % candidates.length);
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        return setMentionIndex((i) => (i - 1 + candidates.length) % candidates.length);
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        return pickMention(candidates[mentionIndex] ?? candidates[0]!);
      }
    }
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void submit();
    }
  };

  const textClasses = 'w-full whitespace-pre-wrap [overflow-wrap:anywhere] text-[17px] leading-relaxed';

  return (
    <div className={cn('flex gap-3', !compact && 'border-b border-border px-4 py-3.5')}>
      {!compact && <Avatar user={me ?? null} size={40} />}
      <div className="min-w-0 flex-1">
        <div className="relative">
          {/* Highlight layer: mirrors the textarea's text exactly, behind it. */}
          <div aria-hidden className={cn(textClasses, 'pointer-events-none absolute inset-0 min-h-[3.25rem] py-1.5')}>
            {tokens.map((token, index) =>
              token.kind === 'text' ? <span key={index}>{token.value}</span> : <span key={index} className="text-primary">{token.value}</span>,
            )}
            {/* A trailing newline needs a character to occupy the line. */}
            {text.endsWith('\n') && '​'}
          </div>
          <textarea
            ref={textareaRef}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setCaret(e.target.selectionStart);
              setMentionIndex(0);
            }}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
            onKeyDown={onKeyDown}
            // eslint-disable-next-line jsx-a11y/no-autofocus
            autoFocus={autoFocus}
            rows={1}
            dir="auto"
            aria-label={editing ? 'Edit your post' : 'Write a post'}
            aria-describedby="composer-counter"
            // A textarea is a textbox, which may declare list autocompletion and
            // what it controls, but not aria-expanded (that belongs to a combobox).
            aria-autocomplete="list"
            aria-controls={candidates.length > 0 ? 'mention-list' : undefined}
            placeholder={placeholder ?? (quote ? 'Add your thoughts…' : poll ? 'Ask a question…' : 'What’s happening?')}
            className={cn(textClasses, 'relative block min-h-[3.25rem] resize-none bg-transparent py-1.5 text-transparent caret-(--text) placeholder:text-fg-muted/80 focus:outline-none')}
          />

          {candidates.length > 0 && (
            <ul id="mention-list" role="listbox" aria-label="People" className="absolute left-0 top-full z-40 mt-1 w-72 max-w-full overflow-hidden rounded-xl border border-border bg-surface py-1 shadow-pop">
              {candidates.map((user, index) => (
                <li key={user.id} role="option" aria-selected={index === mentionIndex}>
                  <button
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      pickMention(user);
                    }}
                    className={cn('flex w-full items-center gap-2.5 px-3 py-2 text-left', index === mentionIndex && 'bg-muted')}
                  >
                    <Avatar user={user} size={32} />
                    <span className="min-w-0">
                      <span className="flex items-center gap-1 truncate text-sm font-semibold">
                        {user.displayName} <VerifiedBadges badges={user.badges} size={14} />
                      </span>
                      <span className="block truncate text-xs text-fg-muted">@{user.username}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {attachments.length > 0 && (
          <ul className={cn('mt-2 grid gap-2', attachments.length === 1 ? 'grid-cols-1' : 'grid-cols-2 sm:grid-cols-3')}>
            {attachments.map((a) => (
              <li key={a.localId} className="relative overflow-hidden rounded-xl border border-border bg-muted">
                {a.kind === 'VIDEO' ? (
                  // eslint-disable-next-line jsx-a11y/media-has-caption
                  <video src={a.previewUrl} className="max-h-64 w-full object-cover" muted playsInline preload="metadata" />
                ) : (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={a.previewUrl} alt={`Attachment: ${a.file.name}`} className="max-h-64 w-full object-cover" />
                )}
                {a.state === 'uploading' && (
                  <div className="absolute inset-x-0 bottom-0 h-1.5 bg-black/30" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(a.progress * 100)} aria-label={`Uploading ${a.file.name}`}>
                    <div className="h-full bg-primary transition-[width]" style={{ width: `${a.progress * 100}%` }} />
                  </div>
                )}
                {a.state === 'error' && (
                  <p role="alert" className="absolute inset-0 flex items-center justify-center bg-black/65 p-3 text-center text-sm font-medium text-white">
                    {a.error}
                  </p>
                )}
                <button
                  type="button"
                  aria-label={`Remove ${a.file.name}`}
                  onClick={() => removeAttachment(a)}
                  className="absolute right-1.5 top-1.5 inline-flex size-7 items-center justify-center rounded-full bg-black/65 text-white hover:bg-black/85"
                >
                  <X className="size-4" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        )}

        {poll && (
          <fieldset className="mt-3 space-y-2 rounded-2xl border border-border p-3">
            <legend className="px-1 text-sm font-semibold">Poll</legend>
            {poll.options.map((option, index) => (
              <div key={index} className="flex items-center gap-2">
                <input
                  value={option}
                  maxLength={limits.poll.optionMaxLength}
                  onChange={(e) => setPoll({ ...poll, options: poll.options.map((o, i) => (i === index ? e.target.value : o)) })}
                  placeholder={`Option ${index + 1}`}
                  aria-label={`Poll option ${index + 1}`}
                  className="h-10 min-w-0 flex-1 rounded-xl border border-border bg-surface px-3 text-sm focus:border-primary focus:outline-none"
                />
                {poll.options.length > limits.poll.minOptions && (
                  <IconButton icon={X} label={`Remove option ${index + 1}`} size="sm" onClick={() => setPoll({ ...poll, options: poll.options.filter((_, i) => i !== index) })} />
                )}
              </div>
            ))}
            <div className="flex items-center justify-between gap-2 pt-1">
              {poll.options.length < limits.poll.maxOptions ? (
                <button type="button" onClick={() => setPoll({ ...poll, options: [...poll.options, ''] })} className="flex items-center gap-1 text-sm font-semibold text-primary">
                  <Plus className="size-4" aria-hidden /> Add option
                </button>
              ) : (
                <span />
              )}
              <label className="flex items-center gap-2 text-sm text-fg-muted">
                Runs for
                <select
                  value={poll.durationHours}
                  onChange={(e) => setPoll({ ...poll, durationHours: Number(e.target.value) })}
                  className="h-8 rounded-lg border border-border bg-surface px-2 text-sm text-fg"
                >
                  {POLL_DURATIONS.map((d) => (
                    <option key={d.hours} value={d.hours}>
                      {d.label}
                    </option>
                  ))}
                </select>
              </label>
              <button type="button" onClick={() => setPoll(null)} className="text-sm font-semibold text-danger">
                Remove poll
              </button>
            </div>
          </fieldset>
        )}

        {quote && (
          <div className="mt-3 rounded-2xl border border-border p-3 text-sm">
            <p className="flex items-center gap-1.5 font-semibold">
              <Avatar user={quote.author} size={20} /> {quote.author.displayName} <span className="font-normal text-fg-muted">@{quote.author.username}</span>
            </p>
            <p className="mt-1 line-clamp-3 text-fg-muted">{quote.content || 'Media post'}</p>
          </div>
        )}

        {error && (
          <p role="alert" className="mt-3 rounded-xl bg-danger-soft px-3 py-2 text-sm text-danger">
            {error}
          </p>
        )}

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5">
          <div className="flex items-center gap-0.5">
            {!editing && (
              <>
                <input
                  ref={fileRef}
                  type="file"
                  multiple
                  hidden
                  accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/quicktime,video/webm"
                  onChange={(e) => addFiles(e.target.files)}
                />
                <IconButton icon={ImagePlus} label="Add photos or video" className="text-primary" disabled={Boolean(poll) || attachments.length >= limits.post.maxMedia} onClick={() => fileRef.current?.click()} />
                <IconButton
                  icon={BarChart3}
                  label="Add a poll"
                  className="text-primary"
                  disabled={attachments.length > 0 || Boolean(poll) || Boolean(quote)}
                  onClick={() => setPoll({ options: ['', ''], durationHours: 24 })}
                />
                {features.reels && singleVideo && <IconButton icon={Clapperboard} label={asReel ? 'Posting as a reel' : 'Post as a reel'} active={asReel} aria-pressed={asReel} onClick={() => setAsReel((v) => !v)} />}
              </>
            )}
            <IconButton icon={EyeOff} label={sensitive ? 'Marked as sensitive' : 'Mark as sensitive'} active={sensitive} aria-pressed={sensitive} onClick={() => setSensitive((v) => !v)} />
            <label className="ml-1 flex items-center">
              <span className="sr-only">Who can see this</span>
              <select
                value={visibility}
                onChange={(e) => setVisibility(e.target.value as PostVisibility)}
                className="h-8 rounded-full border border-border bg-surface px-2.5 text-sm font-semibold text-primary"
              >
                {VISIBILITY.map((v) => (
                  <option key={v.value} value={v.value}>
                    {v.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="flex items-center gap-3">
            <span id="composer-counter" aria-live="polite" className={cn('text-sm tabular-nums', remaining < 0 ? 'font-semibold text-danger' : remaining <= 40 ? 'text-warning' : 'text-fg-muted')}>
              {remaining <= 200 ? remaining : ''}
              <span className="sr-only">{remaining >= 0 ? ` characters remaining` : ` characters over the limit`}</span>
            </span>
            <Button onClick={() => void submit()} disabled={!canSubmit} loading={submitting}>
              {editing ? 'Save' : uploading ? 'Uploading…' : 'Post'}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
