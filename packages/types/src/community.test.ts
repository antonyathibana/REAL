import { describe, expect, it } from 'vitest';
import { COMMUNITY_SLUG_MAX, COMMUNITY_SLUG_PATTERN, communitySlug } from './community';
import { communityParams, createCommunitySchema, updateCommunitySchema } from './schemas';

describe('communitySlug', () => {
  it('lower-cases words and joins them with single hyphens', () => {
    expect(communitySlug('Computer Science')).toBe('computer-science');
    expect(communitySlug('  Placements 2027 — Prep!! ')).toBe('placements-2027-prep');
  });

  it('folds accents instead of splitting words on them', () => {
    expect(communitySlug('Café Society')).toBe('cafe-society');
  });

  it('returns an empty slug when no Latin letters or digits are left', () => {
    expect(communitySlug('தமிழ் மன்றம்')).toBe('');
    expect(communitySlug('!!! ???')).toBe('');
  });

  it('cuts at a word boundary and always matches the database CHECK', () => {
    const slug = communitySlug('word '.repeat(40));
    expect(slug.length).toBeLessThanOrEqual(COMMUNITY_SLUG_MAX);
    expect(slug.endsWith('-')).toBe(false);
    expect(slug).toMatch(COMMUNITY_SLUG_PATTERN);
    expect(communitySlug('x'.repeat(100))).toHaveLength(COMMUNITY_SLUG_MAX);
  });
});

describe('community schemas', () => {
  it('requires a name of a sensible length and defaults the rest', () => {
    expect(createCommunitySchema.parse({ name: '  Coding   Club ' })).toEqual({ name: 'Coding Club', description: '', category: 'GENERAL' });
    expect(createCommunitySchema.safeParse({ name: 'ab' }).success).toBe(false);
    expect(createCommunitySchema.safeParse({ name: 'x'.repeat(51) }).success).toBe(false);
  });

  it('refuses fields the server owns', () => {
    expect(createCommunitySchema.safeParse({ name: 'Coding Club', collegeId: '0190a1b2-0000-7000-8000-000000000000' }).success).toBe(false);
    expect(createCommunitySchema.safeParse({ name: 'Coding Club', memberCount: 900 }).success).toBe(false);
    expect(updateCommunitySchema.safeParse({ slug: 'other' }).success).toBe(false);
    expect(updateCommunitySchema.safeParse({}).success).toBe(false);
  });

  it('accepts only well-formed slugs in the path', () => {
    expect(communityParams.parse({ slug: 'Computer-Science' })).toEqual({ slug: 'computer-science' });
    expect(communityParams.safeParse({ slug: '../admin' }).success).toBe(false);
    expect(communityParams.safeParse({ slug: 'a--b' }).success).toBe(false);
  });
});
