import { describe, expect, it } from 'vitest';
import { $Enums, withUtcSession } from './index';
import * as shared from '@app/types';
import { toPrefixTsQuery, tokenizeQuery, escapeLike } from '@app/search';
import { extensionForMime, mediaPrefix, uploadKey, variantKey } from '@app/storage';

/**
 * The browser bundle cannot import Prisma, so enum values are declared twice:
 * once in the schema and once in @app/types. These tests fail the build if
 * the two ever drift apart.
 */
describe('shared enums mirror the database schema', () => {
  const pairs: [string, readonly string[], Record<string, string>][] = [
    ['AccountType', shared.ACCOUNT_TYPES, $Enums.AccountType],
    ['UserStatus', shared.USER_STATUSES, $Enums.UserStatus],
    ['VerificationType', shared.VERIFICATION_TYPES, $Enums.VerificationType],
    ['VerificationStatus', shared.VERIFICATION_STATUSES, $Enums.VerificationStatus],
    ['AudienceSetting', shared.AUDIENCE_SETTINGS, $Enums.AudienceSetting],
    ['PostVisibility', shared.POST_VISIBILITIES, $Enums.PostVisibility],
    ['PostType', shared.POST_TYPES, $Enums.PostType],
    ['ContentStatus', shared.CONTENT_STATUSES, $Enums.ContentStatus],
    ['MediaKind', shared.MEDIA_KINDS, $Enums.MediaKind],
    ['MediaPurpose', shared.MEDIA_PURPOSES, $Enums.MediaPurpose],
    ['MediaStatus', shared.MEDIA_STATUSES, $Enums.MediaStatus],
    ['ReactionType', shared.REACTION_TYPES, $Enums.ReactionType],
    ['HideReason', shared.HIDE_REASONS, $Enums.HideReason],
    ['StoryType', shared.STORY_TYPES, $Enums.StoryType],
    ['ConversationType', shared.CONVERSATION_TYPES, $Enums.ConversationType],
    ['MemberRole', shared.MEMBER_ROLES, $Enums.MemberRole],
    ['MemberStatus', shared.MEMBER_STATUSES, $Enums.MemberStatus],
    ['MessageType', shared.MESSAGE_TYPES, $Enums.MessageType],
    ['NotificationType', shared.NOTIFICATION_TYPES, $Enums.NotificationType],
    ['ReportTargetType', shared.REPORT_TARGET_TYPES, $Enums.ReportTargetType],
    ['ReportReason', shared.REPORT_REASONS, $Enums.ReportReason],
    ['ReportStatus', shared.REPORT_STATUSES, $Enums.ReportStatus],
    ['CaseStatus', shared.CASE_STATUSES, $Enums.CaseStatus],
    ['CaseDecision', shared.CASE_DECISIONS, $Enums.CaseDecision],
    ['ModerationActionType', shared.MODERATION_ACTION_TYPES, $Enums.ModerationActionType],
    ['RuleType', shared.RULE_TYPES, $Enums.RuleType],
    ['RuleAction', shared.RULE_ACTIONS, $Enums.RuleAction],
    ['AdminRole', shared.ADMIN_ROLES, $Enums.AdminRole],
    ['SuspensionType', shared.SUSPENSION_TYPES, $Enums.SuspensionType],
    ['CollegeRole', shared.COLLEGE_ROLES, $Enums.CollegeRole],
    ['CollegeStatus', shared.COLLEGE_STATUSES, $Enums.CollegeStatus],
    ['CommunityCategory', shared.COMMUNITY_CATEGORIES, $Enums.CommunityCategory],
    ['CommunityRole', shared.COMMUNITY_ROLES, $Enums.CommunityRole],
  ];

  it.each(pairs)('%s', (_name, values, prismaEnum) => {
    expect([...values].sort()).toEqual(Object.values(prismaEnum).sort());
  });

  it('every enforcement action a reviewer can choose is a real action type', () => {
    for (const action of shared.ENFORCEMENT_ACTIONS) expect(shared.MODERATION_ACTION_TYPES).toContain(action);
  });

  it('every report reason has a label', () => {
    for (const reason of shared.REPORT_REASONS) expect(shared.REPORT_REASON_LABELS[reason]).toBeTruthy();
  });
});

describe('withUtcSession', () => {
  it('pins the session time zone to UTC', () => {
    const url = new URL(withUtcSession('postgresql://u:p@host:5432/db?schema=public'));
    expect(url.searchParams.get('options')).toBe('-c timezone=UTC');
    expect(url.searchParams.get('schema')).toBe('public');
  });

  it('keeps existing options and does not override an explicit time zone', () => {
    expect(new URL(withUtcSession('postgresql://h/db?options=-c%20statement_timeout%3D5000')).searchParams.get('options')).toBe('-c statement_timeout=5000 -c timezone=UTC');
    const explicit = 'postgresql://h/db?options=-c%20timezone%3DAsia%2FKolkata';
    expect(withUtcSession(explicit)).toBe(explicit);
  });
});

describe('search query building', () => {
  it('tokenises to word characters only, in any script', () => {
    expect(tokenizeQuery("chai & 'pakora'; DROP TABLE users--")).toEqual(['chai', 'pakora', 'drop', 'table', 'users']);
    expect(tokenizeQuery('नमस्ते दुनिया')).toEqual(['नमस्ते', 'दुनिया']);
  });

  it('builds an AND query with a prefix match on the last word', () => {
    expect(toPrefixTsQuery('monsoon cha')).toBe('monsoon & cha:*');
    expect(toPrefixTsQuery('  !!! ')).toBeNull();
  });

  it('cannot be made to inject tsquery operators', () => {
    expect(toPrefixTsQuery('a | b & !c <-> d:*')).toBe('a & b & c & d:*');
  });

  it('escapes LIKE wildcards', () => {
    expect(escapeLike('100%_sure\\')).toBe('100\\%\\_sure\\\\');
  });
});

describe('object keys', () => {
  it('are built from ids, never from user-supplied file names', () => {
    expect(uploadKey('user-1', 'media-1', 'image/png')).toBe('raw/user-1/media-1.png');
    expect(variantKey('user-1', 'media-1', 'medium', 'webp')).toBe('m/user-1/media-1/medium.webp');
    expect(mediaPrefix('user-1', 'media-1')).toBe('m/user-1/media-1/');
  });

  it('unknown types get a neutral extension', () => {
    expect(extensionForMime('application/x-unknown')).toBe('bin');
    expect(extensionForMime('video/mp4')).toBe('mp4');
  });
});
