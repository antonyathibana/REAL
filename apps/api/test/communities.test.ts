import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { limits } from '@app/config';
import type { CommunityMemberView, CommunityView, Page, PostView } from '@app/types';
import {
  anonymous,
  createCollege,
  deps,
  follow,
  signedIn,
  startApp,
  stopApp,
  type Client,
  type TestCollege,
  type TestContext,
  type TestUser,
} from './support/harness';

/**
 * Communities and the photo-and-video Home feed, against the real API,
 * database and Redis.
 *
 * The rules under test: a community lives inside one college and nobody from
 * outside it can see, join or post in it; reading needs a campus membership,
 * posting needs joining, moderation needs a moderator; and Home only ever
 * carries photos and videos.
 */

let ctx: TestContext;
let campus: TestCollege;
let otherCampus: TestCollege;

beforeAll(async () => {
  ctx = await startApp();
  campus = await createCollege({ name: 'Community College of Arts', domain: 'community.test' });
  otherCampus = await createCollege({ name: 'Elsewhere College', domain: 'elsewhere.test', registrationOpen: false });
});
afterAll(stopApp);

const student = (options: { college?: TestCollege; verified?: boolean } = {}) => signedIn(ctx, { college: options.college ?? campus, verified: options.verified });
let n = 0;
const start = (client: Client, body: Record<string, unknown> = {}) =>
  client.must<CommunityView>('post', '/communities', { name: `Placement Prep ${(n += 1)}`, description: 'Resources and questions', category: 'CAREERS', ...body });
const discuss = (client: Client, slug: string, content: string, extra: Record<string, unknown> = {}) =>
  client.must<PostView>('post', `/communities/${slug}/posts`, { content, ...extra });

/** A photo post, inserted directly: Home's filter is under test, not the upload pipeline. */
async function photo(author: TestUser, content: string, communityId: string | null = null): Promise<string> {
  const row = await deps.prisma.post.create({ data: { authorId: author.id, type: 'IMAGE', content, communityId }, select: { id: true } });
  return row.id;
}

describe('starting a community', () => {
  it('makes the creator its owner and first member, with a slug derived from the name', async () => {
    const owner = await student();
    const created = await start(owner, { name: 'Computer Science — Year 2!' });
    expect(created).toMatchObject({
      slug: 'computer-science-year-2',
      name: 'Computer Science — Year 2!',
      category: 'CAREERS',
      memberCount: 1,
      postCount: 0,
      viewer: { role: 'OWNER', canModerate: true, canManage: true },
    });
    const row = await deps.prisma.community.findUniqueOrThrow({ where: { id: created.id }, select: { collegeId: true, createdById: true } });
    expect(row).toEqual({ collegeId: campus.id, createdById: owner.user.id });
    expect(await deps.prisma.auditLog.count({ where: { action: 'community.create', entityId: created.id } })).toBe(1);
  });

  it('refuses a body that tries to set the college, the slug or the counters', async () => {
    const owner = await student();
    for (const extra of [{ collegeId: otherCampus.id }, { slug: 'chosen-slug' }, { memberCount: 900 }]) {
      const res = await owner.post('/communities', { name: 'Robotics Club', ...extra });
      expect(res.status).toBe(400);
    }
  });

  it('refuses a second community with the same name at the same college, in any letter case', async () => {
    const a = await student();
    const b = await student();
    await start(a, { name: 'Chess Circle' });
    const res = await b.post('/communities', { name: 'CHESS circle' });
    expect(res.status).toBe(409);
    // The same name at another college is a different community.
    const elsewhere = await student({ college: otherCampus });
    expect((await elsewhere.post('/communities', { name: 'Chess Circle' })).status).toBe(201);
  });

  it('is only for verified students', async () => {
    const outsider = await signedIn(ctx); // an account with no college membership
    expect((await outsider.post('/communities', { name: 'No Campus Club' })).status).toBe(403);
    expect((await outsider.get('/communities')).status).toBe(403);
    expect((await anonymous(ctx).get('/communities')).status).toBe(401);
  });
});

describe('college isolation', () => {
  it('never shows, opens or lets anyone join another college’s community', async () => {
    const owner = await student();
    const community = await start(owner, { name: 'Our Campus Only' });
    const foreigner = await student({ college: otherCampus });

    const listed = await foreigner.must<Page<CommunityView>>('get', '/communities?limit=50');
    expect(listed.items.map((c) => c.id)).not.toContain(community.id);
    expect((await foreigner.get(`/communities/${community.slug}`)).status).toBe(404);
    expect((await foreigner.post(`/communities/${community.slug}/join`)).status).toBe(404);
    expect((await foreigner.get(`/communities/${community.slug}/posts`)).status).toBe(404);
    expect((await foreigner.post(`/communities/${community.slug}/posts`, { content: 'hello' })).status).toBe(404);
  });

  it('cannot store a member of another college, even bypassing the API', async () => {
    const owner = await student();
    const community = await start(owner);
    const foreigner = await student({ college: otherCampus });
    await expect(
      deps.prisma.communityMember.create({ data: { communityId: community.id, userId: foreigner.user.id, collegeId: campus.id } }),
    ).rejects.toThrow();
    await expect(
      deps.prisma.communityMember.create({ data: { communityId: community.id, userId: foreigner.user.id, collegeId: otherCampus.id } }),
    ).rejects.toThrow();
  });
});

describe('joining and leaving', () => {
  it('keeps the member count exact and is idempotent', async () => {
    const owner = await student();
    const community = await start(owner);
    const member = await student();

    expect((await member.must<CommunityView>('post', `/communities/${community.slug}/join`)).memberCount).toBe(2);
    const again = await member.must<CommunityView>('post', `/communities/${community.slug}/join`);
    expect(again).toMatchObject({ memberCount: 2, viewer: { role: 'MEMBER', canModerate: false } });

    const joined = await member.must<Page<CommunityView>>('get', '/communities?filter=joined');
    expect(joined.items.map((c) => c.id)).toEqual([community.id]);

    expect((await member.must<CommunityView>('delete', `/communities/${community.slug}/join`)).memberCount).toBe(1);
    expect((await member.must<CommunityView>('delete', `/communities/${community.slug}/join`)).memberCount).toBe(1);
  });

  it('hands ownership to the longest-serving moderator when the owner leaves', async () => {
    const owner = await student();
    const community = await start(owner);
    const early = await student();
    const mod = await student();
    await early.must('post', `/communities/${community.slug}/join`);
    await mod.must('post', `/communities/${community.slug}/join`);
    await owner.must('put', `/communities/${community.slug}/members/${mod.user.id}/role`, { role: 'MODERATOR' });

    await owner.must('delete', `/communities/${community.slug}/join`);
    expect((await mod.must<CommunityView>('get', `/communities/${community.slug}`)).viewer.role).toBe('OWNER');
    expect((await early.must<CommunityView>('get', `/communities/${community.slug}`)).viewer.role).toBe('MEMBER');
  });
});

describe('discussions', () => {
  it('lets members post text, questions and polls, labelled with the community', async () => {
    const owner = await student();
    const community = await start(owner);
    const member = await student();
    await member.must('post', `/communities/${community.slug}/join`);

    const question = await discuss(member, community.slug, 'Which language should we learn for placements?');
    expect(question.community).toEqual({ id: community.id, slug: community.slug, name: community.name });
    expect(question.pinned).toBe(false);
    const poll = await discuss(member, community.slug, 'Hackathon this weekend?', { poll: { options: ['Yes', 'No'], durationHours: 24 } });
    expect(poll.type).toBe('POLL');

    const page = await owner.must<Page<PostView>>('get', `/communities/${community.slug}/posts`);
    expect(page.items.map((p) => p.id)).toEqual([poll.id, question.id]);
    expect((await owner.must<CommunityView>('get', `/communities/${community.slug}`)).postCount).toBe(2);

    // Threaded comments work on community posts unchanged.
    const comment = await owner.must<{ id: string }>('post', `/posts/${question.id}/comments`, { content: 'Java or Python' });
    await member.must('post', `/posts/${question.id}/comments`, { content: 'Python', parentId: comment.id });

    // Deleting your own post keeps the count exact.
    await member.must('delete', `/posts/${question.id}`);
    expect((await owner.must<CommunityView>('get', `/communities/${community.slug}`)).postCount).toBe(1);
  });

  it('requires joining before posting, and keeps community posts public and off reels', async () => {
    const owner = await student();
    const community = await start(owner);
    const visitor = await student();
    const res = await visitor.post(`/communities/${community.slug}/posts`, { content: 'Can I post?' });
    expect(res.status).toBe(403);
    // Reading does not need joining.
    expect((await visitor.get(`/communities/${community.slug}/posts`)).status).toBe(200);

    expect((await owner.post(`/communities/${community.slug}/posts`, { content: 'secret', visibility: 'FOLLOWERS' })).status).toBe(400);
    const own = await discuss(owner, community.slug, 'Starts public');
    expect((await owner.patch(`/posts/${own.id}`, { visibility: 'ONLY_ME' })).status).toBe(400);
  });
});

describe('moderation', () => {
  it('lets moderators pin up to the limit, and lists pinned posts above the rest', async () => {
    const owner = await student();
    const community = await start(owner);
    const member = await student();
    await member.must('post', `/communities/${community.slug}/join`);
    const posts: PostView[] = [];
    for (let i = 0; i <= limits.community.maxPinned; i += 1) posts.push(await discuss(owner, community.slug, `Resource ${i}`));

    expect((await member.post(`/communities/${community.slug}/posts/${posts[0]!.id}/pin`)).status).toBe(403);

    for (let i = 0; i < limits.community.maxPinned; i += 1) {
      expect((await owner.must<PostView>('post', `/communities/${community.slug}/posts/${posts[i]!.id}/pin`)).pinned).toBe(true);
    }
    expect((await owner.post(`/communities/${community.slug}/posts/${posts[limits.community.maxPinned]!.id}/pin`)).status).toBe(409);

    const pinned = await member.must<PostView[]>('get', `/communities/${community.slug}/pinned`);
    expect(pinned.map((p) => p.id).sort()).toEqual(posts.slice(0, limits.community.maxPinned).map((p) => p.id).sort());
    const rest = await member.must<Page<PostView>>('get', `/communities/${community.slug}/posts`);
    expect(rest.items.map((p) => p.id)).toEqual([posts[limits.community.maxPinned]!.id]);

    await owner.must('delete', `/communities/${community.slug}/posts/${posts[0]!.id}/pin`);
    expect((await member.must<PostView[]>('get', `/communities/${community.slug}/pinned`)).length).toBe(limits.community.maxPinned - 1);
  });

  it('lets an appointed moderator remove a post, audits it and tells the author', async () => {
    const owner = await student();
    const community = await start(owner);
    const mod = await student();
    const author = await student();
    for (const c of [mod, author]) await c.must('post', `/communities/${community.slug}/join`);

    // Only the owner appoints moderators, and the owner's own role is fixed.
    expect((await author.put(`/communities/${community.slug}/members/${mod.user.id}/role`, { role: 'MODERATOR' })).status).toBe(403);
    expect((await owner.put(`/communities/${community.slug}/members/${owner.user.id}/role`, { role: 'MEMBER' })).status).toBe(403);
    const appointed = await owner.must<CommunityMemberView>('put', `/communities/${community.slug}/members/${mod.user.id}/role`, { role: 'MODERATOR' });
    expect(appointed.role).toBe('MODERATOR');

    const members = await author.must<Page<CommunityMemberView>>('get', `/communities/${community.slug}/members`);
    expect(members.items.map((m) => m.role)).toEqual(['OWNER', 'MODERATOR', 'MEMBER']);

    const post = await discuss(author, community.slug, 'Off-topic spam');
    expect((await author.delete(`/communities/${community.slug}/posts/${post.id}`)).status).toBe(403);
    await mod.must('delete', `/communities/${community.slug}/posts/${post.id}`);

    expect((await owner.get(`/posts/${post.id}`)).status).toBe(404);
    expect((await owner.must<Page<PostView>>('get', `/communities/${community.slug}/posts`)).items).toEqual([]);
    expect(await deps.prisma.auditLog.count({ where: { action: 'community.post.remove', entityId: post.id, actorId: mod.user.id } })).toBe(1);
    const notice = await deps.prisma.notification.findFirst({ where: { recipientId: author.user.id, type: 'MODERATION' } });
    expect(notice).not.toBeNull();
  });

  it('lets a college moderator moderate any community at their college', async () => {
    const owner = await student();
    const community = await start(owner);
    const collegeMod = await student();
    await deps.prisma.collegeMembership.update({ where: { userId: collegeMod.user.id }, data: { role: 'MODERATOR' } });
    const post = await discuss(owner, community.slug, 'Needs a pin');

    expect((await collegeMod.must<CommunityView>('get', `/communities/${community.slug}`)).viewer).toEqual({
      role: null,
      canModerate: true,
      canManage: false,
    });
    expect((await collegeMod.must<PostView>('post', `/communities/${community.slug}/posts/${post.id}/pin`)).pinned).toBe(true);
  });
});

describe('Home feed', () => {
  it('carries only photos and videos: people you follow, your campus and your communities', async () => {
    const me = await student();
    const friend = await student();
    const classmate = await student();
    const member = await student();
    const foreigner = await student({ college: otherCampus });
    await follow(me, friend.user);

    const owner = await student();
    const community = await start(owner);
    for (const c of [me, member]) await c.must('post', `/communities/${community.slug}/join`);

    const friendText = await friend.must<PostView>('post', '/posts', { content: 'a text-only thought' });
    const friendPhoto = await photo(friend.user, 'College fest today');
    const campusPhoto = await photo(classmate.user, 'Library at sunset');
    const communityPhoto = await photo(member.user, 'Hackathon team', community.id);
    const communityText = await discuss(member, community.slug, 'Which language for placements?');
    const foreignPhoto = await photo(foreigner.user, 'Another campus');

    const home = await me.must<Page<PostView>>('get', '/feed/home?limit=50');
    const homeIds = home.items.map((p) => p.id);
    expect(home.items.every((p) => p.type === 'IMAGE' || p.type === 'VIDEO' || p.type === 'REEL')).toBe(true);
    expect(homeIds).toEqual(expect.arrayContaining([friendPhoto, campusPhoto, communityPhoto]));
    expect(homeIds).not.toContain(friendText.id);
    expect(homeIds).not.toContain(communityText.id);
    expect(homeIds).not.toContain(foreignPhoto);
    // The people you follow come first.
    expect(homeIds[0]).toBe(friendPhoto);

    // For You is unchanged: text posts still reach it.
    const forYou = await me.must<Page<PostView>>('get', '/feed/for-you?limit=50');
    expect(forYou.items.map((p) => p.id)).toContain(friendText.id);
  });

  it('cannot be paged with a For You cursor', async () => {
    const me = await student();
    const friend = await student();
    await follow(me, friend.user);
    for (let i = 0; i < 3; i += 1) await friend.must('post', '/posts', { content: `text ${i}` });
    await photo(friend.user, 'one photo');

    const forYou = await me.must<Page<PostView>>('get', '/feed/for-you?limit=1');
    expect(forYou.nextCursor).toBeTruthy();
    const home = await me.must<Page<PostView>>('get', `/feed/home?limit=10&cursor=${encodeURIComponent(forYou.nextCursor!)}`);
    expect(home.items.every((p) => p.type === 'IMAGE' || p.type === 'VIDEO' || p.type === 'REEL')).toBe(true);
  });

  it('marks every campus account as a verified student, and no one else', async () => {
    const me = await student();
    const staff = await signedIn(ctx);
    const mine = await me.must<PostView>('post', '/posts', { content: 'hello campus' });
    expect(mine.author.badges.student).toBe(true);
    const theirs = await staff.must<PostView>('post', '/posts', { content: 'hello from staff' });
    expect(theirs.author.badges.student).toBe(false);
  });
});

describe('unverified accounts', () => {
  it('cannot start a community or post in one until their contact is verified', async () => {
    const owner = await student();
    const community = await start(owner);
    const unverified = await student({ verified: false });
    await unverified.must('post', `/communities/${community.slug}/join`);
    expect((await unverified.post('/communities', { name: 'Unverified Club' })).status).toBe(403);
    expect((await unverified.post(`/communities/${community.slug}/posts`, { content: 'hi' })).status).toBe(403);
  });
});
