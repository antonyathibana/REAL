import type { AdminRole } from '@app/types';

/**
 * Role-based access control for staff.
 *
 * Environment-free so the web app can import it to decide which admin
 * sections to *show*. That is presentation only: every permission is
 * enforced again by the API, which re-reads the role from the database.
 */

export const PERMISSIONS = [
  'dashboard.view',
  'analytics.view',
  'users.view',
  'users.view_contact',
  'users.suspend',
  'verification.view',
  'verification.decide',
  'content.view',
  'content.remove',
  'reports.view',
  'moderation.review',
  'moderation.rules',
  'suspensions.view',
  'suspensions.lift',
  'messages.metadata',
  'hashtags.manage',
  'system.health',
  'audit.view',
  'config.view',
  'config.edit',
  'staff.manage',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const MODERATOR: Permission[] = [
  'dashboard.view',
  'users.view',
  'content.view',
  'content.remove',
  'reports.view',
  'moderation.review',
  'suspensions.view',
  'hashtags.manage',
];

const SUPPORT: Permission[] = [
  'dashboard.view',
  'users.view',
  'users.view_contact',
  'verification.view',
  'content.view',
  'reports.view',
  'suspensions.view',
];

const ANALYST: Permission[] = ['dashboard.view', 'analytics.view', 'system.health'];

const ADMIN: Permission[] = [
  ...new Set<Permission>([
    ...MODERATOR,
    ...SUPPORT,
    ...ANALYST,
    'users.suspend',
    'verification.decide',
    'moderation.rules',
    'suspensions.lift',
    'messages.metadata',
    'audit.view',
    'config.view',
  ]),
];

export const ROLE_PERMISSIONS: Record<AdminRole, readonly Permission[]> = {
  SUPER_ADMIN: PERMISSIONS,
  ADMIN,
  MODERATOR,
  SUPPORT,
  ANALYST,
};

export function hasPermission(role: AdminRole | null | undefined, permission: Permission): boolean {
  if (!role) return false;
  return ROLE_PERMISSIONS[role].includes(permission);
}

export function permissionsFor(role: AdminRole | null | undefined): readonly Permission[] {
  return role ? ROLE_PERMISSIONS[role] : [];
}

const ROLE_RANK: Record<AdminRole, number> = { SUPER_ADMIN: 4, ADMIN: 3, MODERATOR: 2, SUPPORT: 1, ANALYST: 1 };

/** Staff may only manage roles strictly below their own. */
export function canManageRole(actor: AdminRole, target: AdminRole): boolean {
  return ROLE_RANK[actor] > ROLE_RANK[target];
}
