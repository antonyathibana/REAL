'use client';

import { AlertTriangle, BadgeCheck, Building2, Check, Eye, EyeOff, Info, Loader2, Sparkles, X, type LucideIcon } from 'lucide-react';
import { brand } from '@app/config/brand';
import {
  forwardRef,
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import type { Badges, UserSummary } from '@app/types';
import { cn } from '@/lib/cn';
import { useUi } from '@/stores/ui';

export { cn };

// ------------------------------------------------------------------ Button --

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'outline';
type ButtonSize = 'sm' | 'md' | 'lg';

const VARIANT: Record<ButtonVariant, string> = {
  primary: 'bg-primary text-white hover:bg-primary-hover shadow-sm',
  secondary: 'bg-fg text-bg hover:opacity-90',
  outline: 'border border-border bg-surface text-fg hover:bg-muted',
  ghost: 'text-fg hover:bg-muted',
  danger: 'bg-danger text-white hover:opacity-90',
};
const SIZE: Record<ButtonSize, string> = {
  sm: 'h-8 px-3 text-sm',
  md: 'h-10 px-4 text-sm',
  lg: 'h-12 px-6 text-base',
};

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  icon?: LucideIcon;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'primary', size = 'md', loading, icon: Icon, className, children, disabled, type = 'button', ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cn(
        'inline-flex select-none items-center justify-center gap-2 rounded-full font-semibold transition-[background,opacity,transform] active:scale-[0.98] disabled:opacity-50 disabled:active:scale-100',
        VARIANT[variant],
        SIZE[size],
        className,
      )}
      {...rest}
    >
      {loading ? <Loader2 className="size-4 animate-spin" aria-hidden /> : Icon ? <Icon className="size-4" aria-hidden /> : null}
      {children}
    </button>
  );
});

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: LucideIcon;
  /** Required: icon-only buttons need an accessible name. */
  label: string;
  size?: 'sm' | 'md';
  active?: boolean;
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { icon: Icon, label, size = 'md', active, className, type = 'button', ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      aria-label={label}
      title={label}
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-full text-fg-muted transition-colors hover:bg-muted hover:text-fg disabled:opacity-40',
        size === 'sm' ? 'size-8' : 'size-10',
        active && 'text-primary',
        className,
      )}
      {...rest}
    >
      <Icon className={size === 'sm' ? 'size-4' : 'size-5'} aria-hidden />
    </button>
  );
});

// ------------------------------------------------------------------- Forms --

const fieldBase =
  'w-full rounded-xl border border-border bg-surface px-3.5 text-[15px] text-fg placeholder:text-fg-muted/70 transition-colors focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20 disabled:opacity-60';

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean }>(function Input(
  { className, invalid, ...rest },
  ref,
) {
  return <input ref={ref} aria-invalid={invalid || undefined} className={cn(fieldBase, 'h-11', invalid && 'border-danger', className)} {...rest} />;
});

export const PasswordInput = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean }>(function PasswordInput(
  { className, invalid, ...rest },
  ref,
) {
  const [visible, setVisible] = useState(false);
  const Icon = visible ? EyeOff : Eye;
  const label = visible ? 'Hide password' : 'Show password';
  return (
    <div className="relative">
      <Input ref={ref} {...rest} type={visible ? 'text' : 'password'} invalid={invalid} className={cn('pr-12', className)} />
      <button
        type="button"
        aria-label={label}
        title={label}
        aria-pressed={visible}
        onClick={() => setVisible((current) => !current)}
        className="absolute inset-y-0 right-1 inline-flex size-10 items-center justify-center self-center rounded-full text-fg-muted hover:bg-muted hover:text-fg"
      >
        <Icon className="size-4" aria-hidden />
      </button>
    </div>
  );
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement> & { invalid?: boolean }>(
  function Textarea({ className, invalid, ...rest }, ref) {
    return <textarea ref={ref} aria-invalid={invalid || undefined} className={cn(fieldBase, 'min-h-24 resize-y py-2.5', invalid && 'border-danger', className)} {...rest} />;
  },
);

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(function Select({ className, children, ...rest }, ref) {
  return (
    <select ref={ref} className={cn(fieldBase, 'h-11 appearance-none pr-8', className)} {...rest}>
      {children}
    </select>
  );
});

/** Label + control + hint / error, wired together for assistive technology. */
export function Field({
  label,
  error,
  hint,
  children,
  className,
}: {
  label: string;
  error?: string;
  hint?: string;
  children: (props: { id: string; 'aria-describedby'?: string; invalid: boolean }) => ReactNode;
  className?: string;
}) {
  const id = useId();
  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined;
  return (
    <div className={cn('space-y-1.5', className)}>
      <label htmlFor={id} className="block text-sm font-medium">
        {label}
      </label>
      {children({ id, 'aria-describedby': describedBy, invalid: Boolean(error) })}
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="text-sm text-fg-muted">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

export function Switch({
  checked,
  onChange,
  label,
  description,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  description?: string;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-4 py-3">
      <div className="min-w-0">
        <label htmlFor={id} className="block font-medium">
          {label}
        </label>
        {description && <p className="mt-0.5 text-sm text-fg-muted">{description}</p>}
      </div>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn(
          'relative mt-0.5 h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-50',
          checked ? 'bg-primary' : 'bg-border',
        )}
      >
        <span className={cn('absolute left-0.5 top-0.5 size-5 rounded-full bg-white shadow transition-transform', checked && 'translate-x-5')} />
      </button>
    </div>
  );
}

// ------------------------------------------------------------------ Avatar --

const AVATAR_TINTS = brand.colors.avatarTints;

function tintFor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  return AVATAR_TINTS[Math.abs(hash) % AVATAR_TINTS.length]!;
}

export function Avatar({
  user,
  size = 40,
  className,
  ring,
}: {
  user: Pick<UserSummary, 'username' | 'displayName' | 'avatarUrl'> | null;
  size?: number;
  className?: string;
  /** Story ring: 'unseen' (gradient), 'seen' (grey) or none. */
  ring?: 'unseen' | 'seen';
}) {
  const [failed, setFailed] = useState(false);
  const name = user?.displayName || user?.username || '?';
  const initials = name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => [...w][0] ?? '')
    .join('')
    .toUpperCase();
  const inner = (
    <span
      className={cn('inline-flex shrink-0 select-none items-center justify-center overflow-hidden rounded-full font-semibold text-white', !ring && className)}
      style={{ width: size, height: size, fontSize: Math.max(11, size * 0.38), background: tintFor(user?.username ?? '?') }}
      aria-hidden
    >
      {user?.avatarUrl && !failed ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={user.avatarUrl} alt="" width={size} height={size} loading="lazy" decoding="async" className="size-full object-cover" onError={() => setFailed(true)} />
      ) : (
        initials
      )}
    </span>
  );
  if (!ring) return inner;
  return (
    <span className={cn('inline-flex shrink-0 rounded-full p-[2.5px]', ring === 'unseen' ? 'story-ring' : 'story-ring-seen', className)}>
      <span className="inline-flex rounded-full bg-surface p-[2px]">{inner}</span>
    </span>
  );
}

/**
 * Verification badges. These booleans are the only verification data the
 * client ever receives about another person.
 */
export function VerifiedBadges({ badges, size = 16 }: { badges: Badges; size?: number }) {
  if (!badges.identity && !badges.official && !badges.creator) return null;
  return (
    <span className="inline-flex shrink-0 items-center gap-0.5 align-middle">
      {badges.identity && (
        <span title="Verified Identity" className="inline-flex text-accent">
          <BadgeCheck style={{ width: size, height: size }} aria-hidden />
          <span className="sr-only">Verified Identity</span>
        </span>
      )}
      {badges.official && (
        <span title="Official account" className="inline-flex text-primary">
          <Building2 style={{ width: size - 2, height: size - 2 }} aria-hidden />
          <span className="sr-only">Official account</span>
        </span>
      )}
      {badges.creator && (
        <span title="Verified creator" className="inline-flex text-[#C2185B]">
          <Sparkles style={{ width: size - 2, height: size - 2 }} aria-hidden />
          <span className="sr-only">Verified creator</span>
        </span>
      )}
    </span>
  );
}

export function UserName({ user, className }: { user: UserSummary; className?: string }) {
  return (
    <span className={cn('inline-flex min-w-0 items-center gap-1', className)}>
      <span className="truncate font-semibold">{user.displayName}</span>
      <VerifiedBadges badges={user.badges} />
    </span>
  );
}

// ---------------------------------------------------------------- Feedback --

export function Spinner({ className, label = 'Loading' }: { className?: string; label?: string }) {
  return (
    <span role="status" className={cn('inline-flex items-center justify-center text-fg-muted', className)}>
      <Loader2 className="size-5 animate-spin" aria-hidden />
      <span className="sr-only">{label}</span>
    </span>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn('skeleton', className)} aria-hidden />;
}

export function EmptyState({ icon: Icon, title, description, action }: { icon: LucideIcon; title: string; description?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center px-6 py-16 text-center">
      <span className="mb-4 inline-flex size-14 items-center justify-center rounded-2xl bg-primary-soft text-primary">
        <Icon className="size-7" aria-hidden />
      </span>
      <h2 className="font-display text-xl font-semibold">{title}</h2>
      {description && <p className="mt-1.5 max-w-sm text-fg-muted">{description}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message?: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-center px-6 py-14 text-center">
      <span className="mb-4 inline-flex size-14 items-center justify-center rounded-2xl bg-danger-soft text-danger">
        <AlertTriangle className="size-7" aria-hidden />
      </span>
      <h2 className="font-display text-xl font-semibold">Something went wrong</h2>
      <p className="mt-1.5 max-w-sm text-fg-muted">{message ?? 'We could not load this. Please try again.'}</p>
      {onRetry && (
        <Button variant="outline" className="mt-5" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  );
}

export function Pill({ children, tone = 'neutral', className }: { children: ReactNode; tone?: 'neutral' | 'primary' | 'accent' | 'danger' | 'success' | 'warning'; className?: string }) {
  const tones = {
    neutral: 'bg-muted text-fg-muted',
    primary: 'bg-primary-soft text-primary',
    accent: 'bg-accent-soft text-accent',
    danger: 'bg-danger-soft text-danger',
    success: 'bg-accent-soft text-success',
    warning: 'bg-primary-soft text-warning',
  } as const;
  return <span className={cn('inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold', tones[tone], className)}>{children}</span>;
}

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return <section className={cn('rounded-(--radius-card) border border-border bg-surface', className)}>{children}</section>;
}

// ------------------------------------------------------------------ Dialog --

/**
 * Modal built on the native <dialog> element: the browser provides the focus
 * trap, Escape handling, inert background and screen-reader semantics.
 */
export function Dialog({
  open,
  onClose,
  title,
  children,
  footer,
  size = 'md',
  hideTitle,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  size?: 'sm' | 'md' | 'lg';
  hideTitle?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={onClose}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        // A click on the backdrop (the dialog element itself) dismisses it.
        if (e.target === ref.current) onClose();
      }}
      className={cn(
        'fixed inset-0 m-auto max-h-[min(90dvh,760px)] w-[calc(100%-1.5rem)] overflow-hidden rounded-2xl border border-border bg-surface p-0 text-fg shadow-pop backdrop:bg-black/50 backdrop:backdrop-blur-[2px] open:flex open:animate-pop-in open:flex-col',
        size === 'sm' ? 'max-w-sm' : size === 'lg' ? 'max-w-2xl' : 'max-w-lg',
      )}
    >
      {open && (
        <>
          <header className={cn('flex items-center justify-between gap-3 border-b border-border px-5 py-3', hideTitle && 'sr-only')}>
            <h2 id={titleId} className="font-display text-lg font-semibold">
              {title}
            </h2>
            <IconButton icon={X} label="Close" size="sm" onClick={onClose} />
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
          {footer && <footer className="flex justify-end gap-2 border-t border-border px-5 py-3">{footer}</footer>}
        </>
      )}
    </dialog>
  );
}

/** App-wide confirmation dialog, driven by `confirmDialog()` from the UI store. */
export function ConfirmHost() {
  const request = useUi((s) => s.confirmRequest);
  const settle = useUi((s) => s.settleConfirm);
  return (
    <Dialog
      open={request !== null}
      onClose={() => settle(false)}
      title={request?.title ?? ''}
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={() => settle(false)}>
            Cancel
          </Button>
          <Button variant={request?.destructive ? 'danger' : 'primary'} onClick={() => settle(true)} autoFocus>
            {request?.confirmLabel ?? 'Confirm'}
          </Button>
        </>
      }
    >
      <p className="text-fg-muted">{request?.description}</p>
    </Dialog>
  );
}

/** Toast notifications, announced politely to screen readers. */
export function Toaster() {
  const toasts = useUi((s) => s.toasts);
  const dismiss = useUi((s) => s.dismissToast);
  return (
    <div aria-live="polite" aria-atomic="false" className="pointer-events-none fixed inset-x-0 bottom-20 z-[90] flex flex-col items-center gap-2 px-4 md:bottom-6">
      {toasts.map((t) => {
        const Icon = t.kind === 'success' ? Check : t.kind === 'error' ? AlertTriangle : Info;
        return (
          <div
            key={t.id}
            role={t.kind === 'error' ? 'alert' : 'status'}
            className="pointer-events-auto flex max-w-md animate-slide-up items-center gap-3 rounded-full bg-fg py-2.5 pl-4 pr-2 text-sm font-medium text-bg shadow-pop"
          >
            <Icon className={cn('size-4 shrink-0', t.kind === 'error' ? 'text-[#ff9a8a]' : t.kind === 'success' ? 'text-[#7fd6a0]' : '')} aria-hidden />
            <span>{t.message}</span>
            <button type="button" onClick={() => dismiss(t.id)} aria-label="Dismiss" className="rounded-full p-1.5 opacity-70 hover:opacity-100">
              <X className="size-3.5" aria-hidden />
            </button>
          </div>
        );
      })}
    </div>
  );
}

// -------------------------------------------------------------------- Menu --

export interface MenuItem {
  label: string;
  icon?: LucideIcon;
  onSelect: () => void;
  destructive?: boolean;
  hidden?: boolean;
}

/** Dropdown menu with roving keyboard focus (arrows, Home/End, Escape). */
export function Menu({ trigger, items, label, align = 'right' }: { trigger: LucideIcon; items: MenuItem[]; label: string; align?: 'left' | 'right' }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const visible = items.filter((i) => !i.hidden);

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointer);
    listRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    return () => document.removeEventListener('pointerdown', onPointer);
  }, [open]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const buttons = [...(listRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])];
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'Escape') {
      setOpen(false);
      rootRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      buttons[(index + 1) % buttons.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      buttons[(index - 1 + buttons.length) % buttons.length]?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      buttons[0]?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      buttons[buttons.length - 1]?.focus();
    }
  };

  if (visible.length === 0) return null;
  return (
    <div ref={rootRef} className="relative" onKeyDown={onKeyDown}>
      <IconButton
        icon={trigger}
        label={label}
        size="sm"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
      />
      {open && (
        <div
          ref={listRef}
          role="menu"
          aria-label={label}
          className={cn(
            'absolute top-9 z-40 min-w-52 animate-pop-in overflow-hidden rounded-xl border border-border bg-surface py-1 shadow-pop',
            align === 'right' ? 'right-0' : 'left-0',
          )}
        >
          {visible.map((item) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              onClick={(e) => {
                e.stopPropagation();
                setOpen(false);
                item.onSelect();
              }}
              className={cn(
                'flex w-full items-center gap-3 px-4 py-2.5 text-left text-sm font-medium hover:bg-muted focus:bg-muted focus:outline-none',
                item.destructive && 'text-danger',
              )}
            >
              {item.icon && <item.icon className="size-4 shrink-0" aria-hidden />}
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// -------------------------------------------------------------------- Tabs --

export function Tabs<T extends string>({
  tabs,
  value,
  onChange,
  label,
  className,
}: {
  tabs: { value: T; label: string; count?: number }[];
  value: T;
  onChange: (value: T) => void;
  label: string;
  className?: string;
}) {
  return (
    <div role="tablist" aria-label={label} className={cn('scrollbar-none flex overflow-x-auto border-b border-border', className)}>
      {tabs.map((tab) => {
        const selected = tab.value === value;
        return (
          <button
            key={tab.value}
            type="button"
            role="tab"
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(tab.value)}
            onKeyDown={(e) => {
              const index = tabs.findIndex((t) => t.value === value);
              if (e.key === 'ArrowRight') onChange(tabs[(index + 1) % tabs.length]!.value);
              if (e.key === 'ArrowLeft') onChange(tabs[(index - 1 + tabs.length) % tabs.length]!.value);
            }}
            className={cn(
              'relative min-w-fit flex-1 whitespace-nowrap px-4 py-3.5 text-sm font-semibold transition-colors hover:bg-muted',
              selected ? 'text-fg' : 'text-fg-muted',
            )}
          >
            {tab.label}
            {tab.count !== undefined && tab.count > 0 && <span className="ml-1.5 rounded-full bg-primary px-1.5 py-0.5 text-[11px] text-white">{tab.count}</span>}
            {selected && <span className="absolute inset-x-4 bottom-0 h-[3px] rounded-full bg-primary" aria-hidden />}
          </button>
        );
      })}
    </div>
  );
}
