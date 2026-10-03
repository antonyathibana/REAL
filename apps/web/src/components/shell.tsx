'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bell,
  Bookmark,
  Compass,
  Feather,
  Home,
  LogIn,
  LogOut,
  Mail,
  MoreHorizontal,
  Search,
  Settings,
  ShieldCheck,
  User,
  type LucideIcon,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { brand } from '@app/config/brand';
import type { HashtagView, UserListItem } from '@app/types';
import { api } from '@/lib/api';
import { useAuthActions } from '@/lib/auth';
import { useCampus } from '@/lib/campus';
import { formatCount } from '@/lib/format';
import { qk, useMe, usePublicConfig } from '@/lib/queries';
import { connectSocket } from '@/lib/socket';
import { useUi } from '@/stores/ui';
import { RealWordmark } from './brand';
import { ComposerModal, ReportDialog } from './dialogs';
import { Avatar, Button, Card, Menu, Skeleton, UserName, cn } from './ui';
import { UserRow, UserRowSkeleton } from './user';

interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  badge?: number;
  /** Shown in the mobile bottom bar. */
  mobile?: boolean;
  authOnly?: boolean;
}

function useBadges(enabled: boolean) {
  const notifications = useQuery({
    queryKey: qk.notificationCount,
    queryFn: () => api.get<{ unreadCount: number }>('/notifications/unread-count'),
    enabled,
    staleTime: 60_000,
  });
  const messages = useQuery({
    queryKey: qk.messageCounts,
    queryFn: () => api.get<{ unread: number; requests: number }>('/conversations/unread-count'),
    enabled,
    staleTime: 60_000,
  });
  return { notifications: notifications.data?.unreadCount ?? 0, messages: (messages.data?.unread ?? 0) + (messages.data?.requests ?? 0) };
}

function Badge({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <span className="absolute -right-1.5 -top-1.5 inline-flex min-w-[18px] items-center justify-center rounded-full bg-primary px-1 text-[11px] font-bold leading-[18px] text-white">
      {count > 99 ? '99+' : count}
      <span className="sr-only"> unread</span>
    </span>
  );
}

function isActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

function SearchBox() {
  const router = useRouter();
  const [q, setQ] = useState('');
  return (
    <form
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        if (q.trim()) router.push(`/search?q=${encodeURIComponent(q.trim())}`);
      }}
      className="relative"
    >
      <Search className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-fg-muted" aria-hidden />
      <input
        type="search"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder={`Search ${brand.name}`}
        aria-label={`Search ${brand.name}`}
        className="h-11 w-full rounded-full border border-transparent bg-muted pl-11 pr-4 text-[15px] placeholder:text-fg-muted focus:border-primary focus:bg-surface focus:outline-none"
      />
    </form>
  );
}

function RightPanel({ signedIn }: { signedIn: boolean }) {
  // Both lists are for signed-in students only; a visitor makes no request.
  const trending = useQuery({ queryKey: qk.trendingTags, queryFn: () => api.get<HashtagView[]>('/hashtags/trending', { limit: 6 }), staleTime: 5 * 60_000, enabled: signedIn });
  const suggestions = useQuery({ queryKey: qk.suggestions, queryFn: () => api.get<UserListItem[]>('/suggestions/users', { limit: 4 }), staleTime: 5 * 60_000, enabled: signedIn });

  return (
    <aside aria-label="Discover" className="sticky top-0 hidden h-dvh w-[340px] shrink-0 flex-col gap-4 overflow-y-auto px-5 py-3 lg:flex">
      <SearchBox />

      {!signedIn && (
        <Card className="p-4">
          <h2 className="font-display text-lg font-semibold">{brand.name} is for verified students</h2>
          <p className="mt-1 text-sm text-fg-muted">Sign up with your college email address to see your campus.</p>
          <div className="mt-3 flex gap-2">
            <Link href="/register" className="inline-flex h-9 flex-1 items-center justify-center rounded-full bg-primary text-sm font-semibold text-white hover:bg-primary-hover">
              Sign up
            </Link>
            <Link href="/login" className="inline-flex h-9 flex-1 items-center justify-center rounded-full border border-border text-sm font-semibold hover:bg-muted">
              Log in
            </Link>
          </div>
        </Card>
      )}

      {signedIn && (
      <>
      <Card>
        <h2 className="px-4 pt-3.5 font-display text-lg font-semibold">Trending on campus</h2>
        {trending.isLoading ? (
          <div className="space-y-3 p-4">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-9 w-full" />
            ))}
          </div>
        ) : (trending.data ?? []).length === 0 ? (
          <p className="px-4 py-4 text-sm text-fg-muted">Nothing is trending yet.</p>
        ) : (
          <ul className="py-1.5">
            {trending.data!.map((tag, index) => (
              <li key={tag.tag}>
                <Link href={`/hashtag/${encodeURIComponent(tag.tag)}`} className="flex items-baseline gap-3 px-4 py-2 hover:bg-muted">
                  <span className="w-4 text-sm tabular-nums text-fg-muted">{index + 1}</span>
                  <span className="min-w-0">
                    <span className="block truncate font-semibold">#{tag.tag}</span>
                    <span className="text-xs text-fg-muted">
                      {formatCount(tag.postCount)} {tag.postCount === 1 ? 'post' : 'posts'}
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        <Link href="/explore" className="block rounded-b-(--radius-card) border-t border-border px-4 py-2.5 text-sm font-semibold text-primary hover:bg-muted">
          See more
        </Link>
      </Card>

      <Card>
        <h2 className="px-4 pt-3.5 font-display text-lg font-semibold">People you may know</h2>
        <div className="px-4 pb-2 pt-1">
          {suggestions.isLoading
            ? [0, 1, 2].map((i) => <UserRowSkeleton key={i} compact />)
            : (suggestions.data ?? []).length === 0
              ? <p className="py-3 text-sm text-fg-muted">No suggestions right now.</p>
              : suggestions.data!.map((user) => <UserRow key={user.id} user={user} compact />)}
        </div>
      </Card>
      </>
      )}

      <nav aria-label="Legal" className="flex flex-wrap gap-x-3 gap-y-1 px-1 pb-6 text-xs text-fg-muted">
        <Link href="/privacy" className="hover:underline">
          Privacy
        </Link>
        <Link href="/terms" className="hover:underline">
          Terms
        </Link>
        <span>
          © {new Date().getFullYear()} {brand.name}
        </span>
      </nav>
    </aside>
  );
}

/**
 * The application frame: left navigation, main column and right discovery
 * panel on desktop; top bar and bottom navigation on mobile.
 */
export function AppShell({ children, wide }: { children: ReactNode; wide?: boolean }) {
  const pathname = usePathname();
  const router = useRouter();
  const qc = useQueryClient();
  const me = useMe();
  const config = usePublicConfig();
  const { logout } = useAuthActions();
  const openComposer = useUi((s) => s.openComposer);
  const user = me.data ?? null;
  const badges = useBadges(Boolean(user));
  const campus = useCampus();

  // A student who has not chosen a department, course and year yet finishes
  // that first. (Staff accounts have no membership and are left alone.)
  const needsOnboarding = Boolean(user && campus.data && !campus.data.onboarded);
  useEffect(() => {
    if (needsOnboarding) router.replace('/onboarding');
  }, [needsOnboarding, router]);

  // One realtime connection for the whole signed-in session.
  useEffect(() => {
    if (!user) return;
    return connectSocket(qc, user.id);
  }, [user?.id, qc]); // eslint-disable-line react-hooks/exhaustive-deps

  // Only what exists is listed. Communities, events and opportunities join
  // this list when they are built, not before.
  const items: NavItem[] = [
    { href: '/home', label: 'Home', icon: Home, mobile: true, authOnly: true },
    { href: '/explore', label: 'Discover', icon: Compass, mobile: true, authOnly: true },
    { href: '/messages', label: 'Messages', icon: Mail, badge: badges.messages, mobile: true, authOnly: true },
    { href: '/notifications', label: 'Notifications', icon: Bell, badge: badges.notifications, mobile: true, authOnly: true },
    { href: '/bookmarks', label: 'Bookmarks', icon: Bookmark, authOnly: true },
    ...(user ? [{ href: `/profile/${user.username}`, label: 'Profile', icon: User, mobile: true }] : []),
    { href: '/settings', label: 'Settings', icon: Settings, authOnly: true },
    ...(user?.adminRole ? [{ href: '/admin', label: 'Admin', icon: ShieldCheck }] : []),
  ];
  const visible = items.filter((i) => user || !i.authOnly);
  const immersive = pathname.startsWith('/messages');

  return (
    <div className="mx-auto flex min-h-dvh max-w-[1280px]">
      {/* ---- left navigation (tablet: icons, desktop: icons + labels) ---- */}
      <header className="sticky top-0 hidden h-dvh shrink-0 flex-col justify-between border-r border-border px-2 py-3 md:flex xl:w-64 xl:px-4">
        <div>
          {/*
            The same wordmark at two sizes: small in the icon-only rail, full
            size beside the labels. The sizes are switched by wrapper elements
            because the wordmark sets its own `display`.
          */}
          <div className="mb-3 flex justify-center xl:justify-start xl:px-2">
            <span className="xl:hidden">
              <RealWordmark href={user ? '/home' : '/'} width={52} />
            </span>
            <span className="hidden xl:inline">
              <RealWordmark href={user ? '/home' : '/'} width={126} />
            </span>
          </div>
          <nav aria-label="Main">
            <ul className="space-y-0.5">
              {visible.map(({ href, label, icon: Icon, badge }) => {
                const active = isActive(pathname, href);
                return (
                  <li key={href}>
                    <Link
                      href={href}
                      aria-current={active ? 'page' : undefined}
                      className={cn(
                        'flex h-12 items-center gap-4 rounded-full px-3 text-[17px] transition-colors hover:bg-muted',
                        active ? 'font-bold text-primary' : 'font-medium',
                      )}
                    >
                      <span className="relative">
                        <Icon className="size-6" strokeWidth={active ? 2.5 : 2} aria-hidden />
                        <Badge count={badge ?? 0} />
                      </span>
                      <span className="hidden xl:inline">{label}</span>
                      <span className="sr-only xl:hidden">{label}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </nav>
          {user ? (
            <>
              <div className="mt-4 hidden xl:block">
                <Button size="lg" className="w-full" onClick={() => openComposer()}>
                  Create Post
                </Button>
              </div>
              <div className="mt-4 xl:hidden">
                <button
                  type="button"
                  onClick={() => openComposer()}
                  aria-label="New post"
                  className="inline-flex size-12 items-center justify-center rounded-full bg-primary text-white shadow-sm hover:bg-primary-hover"
                >
                  <Feather className="size-5" aria-hidden />
                </button>
              </div>
            </>
          ) : (
            <Link href="/login" className="mt-4 flex size-12 items-center justify-center gap-2 rounded-full bg-primary font-semibold text-white hover:bg-primary-hover xl:h-12 xl:w-full">
              <LogIn className="size-5 xl:hidden" aria-hidden />
              <span className="hidden xl:inline">Log in</span>
              <span className="sr-only xl:hidden">Log in</span>
            </Link>
          )}
        </div>

        {user && (
          <div className="flex items-center gap-2.5 rounded-full p-2 xl:pr-1">
            <Link href={`/profile/${user.username}`} className="shrink-0 rounded-full" aria-label="Your profile">
              <Avatar user={user} size={40} />
            </Link>
            <div className="hidden min-w-0 flex-1 xl:block">
              <UserName user={user} className="max-w-full text-sm" />
              <p className="truncate text-sm text-fg-muted">@{user.username}</p>
            </div>
            <div className="hidden xl:block">
              <Menu
                trigger={MoreHorizontal}
                label="Account menu"
                items={[
                  { label: 'Settings', icon: Settings, onSelect: () => router.push('/settings') },
                  { label: 'Log out', icon: LogOut, onSelect: () => void logout() },
                ]}
              />
            </div>
          </div>
        )}
      </header>

      {/* ---- main column ---- */}
      <div className={cn('flex min-w-0 flex-1 flex-col', !wide && 'md:max-w-[640px]', !immersive && 'pb-16 md:pb-0')}>
        {!immersive && (
          <div className="sticky top-0 z-30 flex items-center justify-between border-b border-border bg-bg/85 px-4 py-2 backdrop-blur md:hidden">
            <RealWordmark href={user ? '/home' : '/'} width={90} className="-ml-1.5" />
            <div className="flex items-center gap-1">
              <Link href="/search" aria-label="Search" className="inline-flex size-10 items-center justify-center rounded-full hover:bg-muted">
                <Search className="size-5" aria-hidden />
              </Link>
              {user ? (
                <Link href={`/profile/${user.username}`} aria-label="Your profile" className="rounded-full">
                  <Avatar user={user} size={30} />
                </Link>
              ) : (
                <Link href="/login" className="rounded-full bg-primary px-3.5 py-1.5 text-sm font-semibold text-white">
                  Log in
                </Link>
              )}
            </div>
          </div>
        )}

        {config.data?.maintenanceBanner && (
          <p role="status" className="border-b border-border bg-primary-soft px-4 py-2 text-center text-sm font-medium">
            {config.data.maintenanceBanner}
          </p>
        )}
        {user && !user.contactVerified && (
          <p role="status" className="border-b border-border bg-primary-soft px-4 py-2.5 text-sm">
            Confirm your {user.email ? 'email address' : 'mobile number'} to post, follow and message.{' '}
            <Link href="/verify" className="font-semibold text-primary underline">
              Verify now
            </Link>
          </p>
        )}
        {user?.deletionScheduledAt && (
          <p role="alert" className="border-b border-border bg-danger-soft px-4 py-2.5 text-sm">
            This account is scheduled for deletion on {new Date(user.deletionScheduledAt).toLocaleDateString(brand.locale, { dateStyle: 'long' })}.{' '}
            <Link href="/settings" className="font-semibold underline">
              Cancel deletion
            </Link>
          </p>
        )}

        <main id="main" className={cn('min-w-0 flex-1 md:border-r md:border-border', wide && 'md:border-r-0')}>
          {needsOnboarding ? null : children}
        </main>
      </div>

      {!wide && <RightPanel signedIn={Boolean(user)} />}

      {/* ---- mobile bottom navigation ---- */}
      {!pathname.startsWith('/messages/') && (
        <nav aria-label="Main" className="safe-bottom fixed inset-x-0 bottom-0 z-40 border-t border-border bg-bg/95 backdrop-blur md:hidden">
          <ul className="flex h-14 items-stretch">
            {visible
              .filter((i) => i.mobile)
              .map(({ href, label, icon: Icon, badge }) => {
                const active = isActive(pathname, href);
                return (
                  <li key={href} className="flex-1">
                    <Link href={href} aria-current={active ? 'page' : undefined} aria-label={label} className={cn('flex h-full items-center justify-center', active ? 'text-primary' : 'text-fg-muted')}>
                      <span className="relative">
                        <Icon className="size-6" strokeWidth={active ? 2.5 : 2} aria-hidden />
                        <Badge count={badge ?? 0} />
                      </span>
                    </Link>
                  </li>
                );
              })}
            {!user && (
              <li className="flex-1">
                <Link href="/login" aria-label="Log in" className="flex h-full items-center justify-center text-fg-muted">
                  <LogIn className="size-6" aria-hidden />
                </Link>
              </li>
            )}
          </ul>
        </nav>
      )}

      {/* Floating compose button (phones). Left off screens where it would sit on top of the page's own actions. */}
      {user && !immersive && !pathname.startsWith('/post/') && !pathname.startsWith('/settings') && (
        <button
          type="button"
          onClick={() => openComposer()}
          aria-label="New post"
          className="fixed bottom-20 right-4 z-40 inline-flex size-14 items-center justify-center rounded-full bg-primary text-white shadow-pop md:hidden"
        >
          <Feather className="size-6" aria-hidden />
        </button>
      )}

      <ComposerModal />
      <ReportDialog />
    </div>
  );
}

/** Sticky page heading used at the top of the main column. */
export function PageHeader({
  title,
  subtitle,
  back,
  action,
  children,
  documentTitle = true,
}: {
  title: string;
  subtitle?: string;
  back?: boolean;
  action?: ReactNode;
  children?: ReactNode;
  /**
   * Mirror the heading into the browser tab. Static routes already get the
   * same title from their route metadata; this keeps it right for content
   * only the signed-in viewer can see (e.g. a private profile's name). Pass
   * false where the route's own metadata is the better tab title.
   */
  documentTitle?: boolean;
}) {
  const router = useRouter();
  useEffect(() => {
    if (documentTitle) document.title = `${title} | ${brand.name}`;
  }, [title, documentTitle]);
  return (
    <div className="sticky top-[47px] z-20 border-b border-border bg-bg/85 backdrop-blur md:top-0">
      <div className="flex min-h-14 items-center gap-3 px-4 py-2">
        {back && (
          <button type="button" onClick={() => router.back()} aria-label="Go back" className="-ml-2 inline-flex size-9 items-center justify-center rounded-full hover:bg-muted">
            <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="m15 18-6-6 6-6" />
            </svg>
          </button>
        )}
        <div className="min-w-0 flex-1">
          <h1 className="truncate font-display text-xl font-semibold leading-tight">{title}</h1>
          {subtitle && <p className="truncate text-sm text-fg-muted">{subtitle}</p>}
        </div>
        {action}
      </div>
      {children}
    </div>
  );
}
