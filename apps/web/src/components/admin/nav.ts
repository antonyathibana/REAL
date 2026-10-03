'use client';

import { useQuery } from '@tanstack/react-query';
import {
  Activity,
  BadgeCheck,
  BarChart3,
  FileText,
  Flag,
  Gavel,
  Hash,
  LayoutDashboard,
  Mail,
  MessageSquare,
  ScrollText,
  Settings2,
  ShieldBan,
  Users,
  UsersRound,
  type LucideIcon,
} from 'lucide-react';
import type { Permission } from '@app/auth/rbac';
import type { AdminRole } from '@app/types';
import { api } from '@/lib/api';
import { qk } from '@/lib/queries';

export interface AdminSection {
  slug: string;
  label: string;
  icon: LucideIcon;
  permission: Permission;
}

export const ADMIN_SECTIONS: AdminSection[] = [
  { slug: '', label: 'Overview', icon: LayoutDashboard, permission: 'dashboard.view' },
  { slug: 'users', label: 'Users', icon: Users, permission: 'users.view' },
  { slug: 'verification', label: 'Verification', icon: BadgeCheck, permission: 'verification.view' },
  { slug: 'posts', label: 'Posts', icon: FileText, permission: 'content.view' },
  { slug: 'comments', label: 'Comments', icon: MessageSquare, permission: 'content.view' },
  { slug: 'reports', label: 'Reports', icon: Flag, permission: 'reports.view' },
  { slug: 'moderation', label: 'Moderation', icon: Gavel, permission: 'moderation.review' },
  { slug: 'suspensions', label: 'Suspensions', icon: ShieldBan, permission: 'suspensions.view' },
  { slug: 'messages', label: 'Messages', icon: Mail, permission: 'messages.metadata' },
  { slug: 'analytics', label: 'Analytics', icon: BarChart3, permission: 'analytics.view' },
  { slug: 'hashtags', label: 'Hashtags', icon: Hash, permission: 'hashtags.manage' },
  { slug: 'system', label: 'System health', icon: Activity, permission: 'system.health' },
  { slug: 'audit', label: 'Audit logs', icon: ScrollText, permission: 'audit.view' },
  { slug: 'config', label: 'Configuration', icon: Settings2, permission: 'config.view' },
  { slug: 'staff', label: 'Staff', icon: UsersRound, permission: 'staff.manage' },
];

export interface AdminIdentity {
  role: AdminRole;
  permissions: Permission[];
}

export function useAdminIdentity() {
  return useQuery({ queryKey: qk.admin('me'), queryFn: () => api.get<AdminIdentity>('/admin/me'), retry: false, staleTime: 60_000 });
}
