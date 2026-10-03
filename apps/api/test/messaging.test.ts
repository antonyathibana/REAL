import { io as connectSocket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { limits } from '@app/config';
import type { ConversationView, MessageView, NotificationView, Page } from '@app/types';
import {
  ORIGIN,
  anonymous,
  browser,
  createUser,
  deps,
  eventually,
  follow,
  nextEvent,
  PASSWORD,
  signedIn,
  socketFor,
  startApp,
  stopApp,
  type Client,
  type TestContext,
  type TestSocket,
} from './support/harness';

let ctx: TestContext;
const sockets: TestSocket[] = [];
beforeAll(async () => {
  ctx = await startApp();
});
afterAll(async () => {
  for (const s of sockets) s.disconnect();
  await stopApp();
});

async function socket(client: Client): Promise<TestSocket> {
  const s = await socketFor(ctx, client);
  sockets.push(s);
  return s;
}

/** Two accounts that follow each other, so messages go straight to the inbox. */
async function friends(): Promise<[Client & { user: { id: string; username: string } }, Client & { user: { id: string; username: string } }]> {
  const a = await signedIn(ctx);
  const b = await signedIn(ctx);
  await follow(a, b.user);
  await follow(b, a.user);
  return [a, b];
}

const direct = (from: Client, toId: string) => from.must<ConversationView>('post', '/conversations', { type: 'DIRECT', userIds: [toId] });
const send = (from: Client, conversationId: string, body: Record<string, unknown>) =>
  from.must<MessageView>('post', `/conversations/${conversationId}/messages`, body);
const history = async (client: Client, conversationId: string) =>
  (await client.get<Page<MessageView>>(`/conversations/${conversationId}/messages`)).data.items;

describe('direct messages', () => {
  it('opens one conversation per pair and exchanges messages with unread counts', async () => {
    const [a, b] = await friends();
    const conversation = await direct(a, b.user.id);
    expect(conversation).toMatchObject({ type: 'DIRECT', myStatus: 'ACTIVE', unreadCount: 0 });
    // Opening it again (from either side) returns the same conversation.
    expect((await direct(a, b.user.id)).id).toBe(conversation.id);
    expect((await direct(b, a.user.id)).id).toBe(conversation.id);

    const first = await send(a, conversation.id, { content: 'Hey! चाय?' });
    expect(first).toMatchObject({ type: 'TEXT', content: 'Hey! चाय?', deleted: false, receipt: 'SENT' });
    expect(first.sender?.id).toBe(a.user.id);
    await send(a, conversation.id, { content: 'Second message' });

    const inbox = (await b.get<Page<ConversationView>>('/conversations')).data.items;
    expect(inbox).toHaveLength(1);
    expect(inbox[0]).toMatchObject({ id: conversation.id, unreadCount: 2 });
    expect(inbox[0]!.lastMessage?.content).toBe('Second message');
    expect((await b.get('/conversations/unread-count')).data).toMatchObject({ unread: 2, requests: 0 });

    expect((await history(b, conversation.id)).map((m) => m.content)).toEqual(['Second message', 'Hey! चाय?']);

    // Reading clears the count and the sender sees a read receipt.
    await b.must('post', `/conversations/${conversation.id}/read`);
    expect((await b.get('/conversations/unread-count')).data).toMatchObject({ unread: 0 });
    expect((await history(a, conversation.id))[0]!.receipt).toBe('READ');
  });

  it('only participants can read or write a conversation', async () => {
    const [a, b] = await friends();
    const outsider = await signedIn(ctx);
    const conversation = await direct(a, b.user.id);
    const message = await send(a, conversation.id, { content: 'private words' });

    expect((await outsider.get(`/conversations/${conversation.id}`)).status).toBe(404);
    expect((await outsider.get(`/conversations/${conversation.id}/messages`)).status).toBe(404);
    expect((await outsider.post(`/conversations/${conversation.id}/messages`, { content: 'let me in' })).status).toBe(404);
    expect((await outsider.post(`/conversations/${conversation.id}/read`)).status).toBe(404);
    expect((await outsider.patch(`/messages/${message.id}`, { content: 'rewritten' })).status).toBe(404);
    expect((await outsider.delete(`/messages/${message.id}`)).status).toBe(404);
    expect((await outsider.put(`/messages/${message.id}/reaction`, { emoji: '👍' })).status).toBe(404);
    expect((await outsider.post(`/messages/${message.id}/forward`, { conversationIds: [conversation.id] })).status).toBe(404);
    expect((await anonymous(ctx).get('/conversations')).status).toBe(401);
  });

  it('is idempotent on the client id, so a retried send never duplicates', async () => {
    const [a, b] = await friends();
    const conversation = await direct(a, b.user.id);
    const clientId = 'client-msg-0001';
    const [one, two, three] = await Promise.all([
      send(a, conversation.id, { content: 'sent once', clientId }),
      send(a, conversation.id, { content: 'sent once', clientId }),
      send(a, conversation.id, { content: 'sent once', clientId }),
    ]);
    expect(new Set([one.id, two.id, three.id]).size).toBe(1);
    expect(await history(b, conversation.id)).toHaveLength(1);
    expect((await b.get<Page<ConversationView>>('/conversations')).data.items[0]!.unreadCount).toBe(1);
    // The same key from another sender is a different message.
    await send(b, conversation.id, { content: 'my own key', clientId });
    expect(await history(b, conversation.id)).toHaveLength(2);
  });

  it('replies, reacts, edits within the window, deletes for everyone and forwards', async () => {
    const [a, b] = await friends();
    const c = await signedIn(ctx);
    await follow(a, c.user);
    await follow(c, a.user);
    const conversation = await direct(a, b.user.id);
    const original = await send(a, conversation.id, { content: 'the original' });

    const reply = await send(b, conversation.id, { content: 'replying', replyToId: original.id });
    expect(reply.replyTo).toMatchObject({ id: original.id, excerpt: 'the original' });

    expect((await b.put(`/messages/${original.id}/reaction`, { emoji: '❤️' })).data).toEqual({ emoji: '❤️' });
    await b.put(`/messages/${original.id}/reaction`, { emoji: '😂' });
    const reacted = (await history(a, conversation.id)).find((m) => m.id === original.id)!;
    expect(reacted.reactions).toEqual([{ emoji: '😂', count: 1, mine: false }]);
    expect((await b.delete(`/messages/${original.id}/reaction`)).data).toEqual({ emoji: null });

    // Edit: sender only, within the window.
    expect((await b.patch(`/messages/${original.id}`, { content: 'not mine' })).status).toBeGreaterThanOrEqual(403);
    const edited = (await a.patch<MessageView>(`/messages/${original.id}`, { content: 'the original, edited' })).data;
    expect(edited.content).toBe('the original, edited');
    expect(edited.editedAt).not.toBeNull();

    // Forward into another conversation.
    const other = await direct(a, c.user.id);
    expect((await a.post(`/messages/${original.id}/forward`, { conversationIds: [other.id, other.id] })).data).toEqual({ forwarded: 1 });
    expect((await history(c, other.id))[0]).toMatchObject({ conversationId: other.id, forwarded: true, content: 'the original, edited' });
    // You can only forward into conversations you belong to.
    const foreign = await direct(b, c.user.id).catch(() => null);
    if (foreign) expect((await a.post(`/messages/${original.id}/forward`, { conversationIds: [foreign.id] })).status).toBe(404);

    // Once the edit window has passed the text is final.
    const second = await send(a, conversation.id, { content: 'an older message' });
    await deps.prisma.message.update({ where: { id: second.id }, data: { createdAt: new Date(Date.now() - (limits.message.editWindowMinutes + 2) * 60_000) } });
    expect((await a.patch(`/messages/${second.id}`, { content: 'too late' })).status).toBeGreaterThanOrEqual(400);

    // Delete for everyone: the content is gone for both sides.
    expect((await b.delete(`/messages/${original.id}`)).status).toBeGreaterThanOrEqual(403);
    expect((await a.delete(`/messages/${original.id}`)).data).toEqual({ deleted: true });
    for (const client of [a, b]) {
      const gone = (await history(client, conversation.id)).find((m) => m.id === original.id)!;
      expect(gone).toMatchObject({ deleted: true, content: '' });
    }
    expect((await deps.prisma.message.findUniqueOrThrow({ where: { id: original.id } })).content).toBe('');
  });

  it('searches only the caller’s own conversations', async () => {
    const [a, b] = await friends();
    const outsider = await signedIn(ctx);
    const conversation = await direct(a, b.user.id);
    await send(a, conversation.id, { content: 'the saffron suitcase is at the station' });
    const mine = (await b.get<Page<MessageView>>('/messages/search?q=saffron')).data;
    expect(mine.items.map((m) => m.content)).toEqual(['the saffron suitcase is at the station']);
    expect((await outsider.get<Page<MessageView>>('/messages/search?q=saffron')).data.items).toEqual([]);
    const scoped = await outsider.get<Page<MessageView>>(`/messages/search?q=saffron&conversationId=${conversation.id}`);
    expect(scoped.status === 404 || scoped.data.items.length === 0).toBe(true);
  });

  it('paginates message history with a cursor', async () => {
    const [a, b] = await friends();
    const conversation = await direct(a, b.user.id);
    for (let i = 0; i < 9; i += 1) await send(a, conversation.id, { content: `message ${i}` });
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: Page<MessageView> = (
        await b.get<Page<MessageView>>(`/conversations/${conversation.id}/messages?limit=4${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`)
      ).data;
      seen.push(...page.items.map((m) => m.content));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toEqual(Array.from({ length: 9 }, (_, i) => `message ${8 - i}`));
  });

  it('validates messages', async () => {
    const [a, b] = await friends();
    const conversation = await direct(a, b.user.id);
    expect((await a.post(`/conversations/${conversation.id}/messages`, { content: '   ' })).status).toBe(400);
    expect((await a.post(`/conversations/${conversation.id}/messages`, { content: 'x'.repeat(limits.message.maxLength + 1) })).status).toBe(400);
    expect((await a.post(`/conversations/${conversation.id}/messages`, { content: 'hi', mediaIds: ['00000000-0000-7000-8000-000000000000'] })).status).toBe(400);
    expect((await a.post('/conversations', { type: 'DIRECT', userIds: [a.user.id] })).status).toBeGreaterThanOrEqual(400);
    expect((await a.post('/conversations', { type: 'DIRECT', userIds: ['00000000-0000-7000-8000-000000000000'] })).status).toBe(404);
  });
});

describe('message requests and permissions', () => {
  it('routes a stranger’s first message to requests until it is accepted', async () => {
    const stranger = await signedIn(ctx);
    const recipient = await signedIn(ctx);
    const conversation = await direct(stranger, recipient.user.id);
    await send(stranger, conversation.id, { content: 'hello, we have not met' });

    expect((await recipient.get<Page<ConversationView>>('/conversations')).data.items).toEqual([]);
    const requests = (await recipient.get<Page<ConversationView>>('/conversations?filter=requests')).data.items;
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ id: conversation.id, myStatus: 'REQUEST' });
    expect((await recipient.get('/conversations/unread-count')).data).toMatchObject({ unread: 0, requests: 1 });
    // A pending request does not let the recipient be pinged with a "message" notification.
    const notes = (await recipient.get<Page<NotificationView>>('/notifications')).data.items;
    expect(notes.filter((n) => n.type === 'MESSAGE')).toEqual([]);
    // The recipient cannot reply until they accept.
    expect((await recipient.post(`/conversations/${conversation.id}/messages`, { content: 'who is this?' })).status).toBeGreaterThanOrEqual(400);

    const accepted = (await recipient.post<ConversationView>(`/conversations/${conversation.id}/accept`)).data;
    expect(accepted.myStatus).toBe('ACTIVE');
    expect((await recipient.get<Page<ConversationView>>('/conversations')).data.items.map((c) => c.id)).toEqual([conversation.id]);
    expect((await recipient.post(`/conversations/${conversation.id}/messages`, { content: 'nice to meet you' })).status).toBe(201);
  });

  it('declining a request removes it and stops further messages', async () => {
    const stranger = await signedIn(ctx);
    const recipient = await signedIn(ctx);
    const conversation = await direct(stranger, recipient.user.id);
    await send(stranger, conversation.id, { content: 'unwanted' });
    expect((await recipient.post(`/conversations/${conversation.id}/decline`)).data).toEqual({ declined: true });
    expect((await recipient.get<Page<ConversationView>>('/conversations?filter=requests')).data.items).toEqual([]);
    expect((await stranger.post(`/conversations/${conversation.id}/messages`, { content: 'again?' })).status).toBeGreaterThanOrEqual(400);
  });

  it('honours the "who can message me" setting and blocks', async () => {
    const closed = await signedIn(ctx);
    const followersOnly = await signedIn(ctx);
    const sender = await signedIn(ctx);
    await closed.patch('/users/me/privacy', { messagePermission: 'NOBODY' });
    await followersOnly.patch('/users/me/privacy', { messagePermission: 'FOLLOWERS' });

    expect((await sender.post('/conversations', { type: 'DIRECT', userIds: [closed.user.id] })).status).toBe(403);
    expect((await sender.post('/conversations', { type: 'DIRECT', userIds: [followersOnly.user.id] })).status).toBe(403);
    await follow(sender, followersOnly.user);
    expect((await sender.post('/conversations', { type: 'DIRECT', userIds: [followersOnly.user.id] })).status).toBe(201);

    // Blocking ends an existing conversation in both directions.
    const [a, b] = await friends();
    const conversation = await direct(a, b.user.id);
    await send(a, conversation.id, { content: 'before the block' });
    await b.must('post', `/users/${a.user.id}/block`);
    expect((await a.post(`/conversations/${conversation.id}/messages`, { content: 'after the block' })).status).toBeGreaterThanOrEqual(400);
    expect((await b.post(`/conversations/${conversation.id}/messages`, { content: 'from the blocker' })).status).toBeGreaterThanOrEqual(400);
  });

  it('requires a verified contact to message', async () => {
    const unverified = await signedIn(ctx, { verified: false });
    const target = await signedIn(ctx);
    const res = await unverified.post('/conversations', { type: 'DIRECT', userIds: [target.user.id] });
    expect(res.status).toBe(403);
    expect(res.error.code).toBe('CONTACT_NOT_VERIFIED');
  });
});

describe('group conversations', () => {
  it('creates a group, manages members by role, and lets people leave', async () => {
    const owner = await signedIn(ctx);
    const m1 = await signedIn(ctx);
    const m2 = await signedIn(ctx);
    const late = await signedIn(ctx);
    for (const m of [m1, m2, late]) {
      await follow(owner, m.user);
      await follow(m, owner.user);
    }

    const group = await owner.must<ConversationView>('post', '/conversations', { type: 'GROUP', title: 'Weekend trek', userIds: [m1.user.id, m2.user.id] });
    expect(group).toMatchObject({ type: 'GROUP', title: 'Weekend trek', myRole: 'OWNER' });
    expect(group.members).toHaveLength(3);
    expect((await owner.post('/conversations', { type: 'GROUP', userIds: [m1.user.id] })).status).toBe(400);

    await send(owner, group.id, { content: 'Who is in?' });
    expect((await history(m1, group.id)).map((m) => m.content)).toContain('Who is in?');

    // Members cannot add or remove people, or rename the group.
    expect((await m1.post(`/conversations/${group.id}/members`, { userIds: [late.user.id] })).status).toBe(403);
    expect((await m1.delete(`/conversations/${group.id}/members/${m2.user.id}`)).status).toBe(403);
    expect((await m1.patch(`/conversations/${group.id}`, { title: 'Hijacked' })).status).toBe(403);
    // Anyone can mute a conversation for themselves.
    expect((await m1.patch<ConversationView>(`/conversations/${group.id}`, { muted: true })).data.muted).toBe(true);

    expect((await owner.patch<ConversationView>(`/conversations/${group.id}`, { title: 'Weekend trek 🥾' })).data.title).toBe('Weekend trek 🥾');
    expect((await owner.post<ConversationView>(`/conversations/${group.id}/members`, { userIds: [late.user.id] })).data.members.filter((m) => m.status === 'ACTIVE')).toHaveLength(4);
    expect((await owner.delete(`/conversations/${group.id}/members/${m2.user.id}`)).data).toEqual({ removed: true });
    expect((await m2.get(`/conversations/${group.id}/messages`)).status).toBe(404);
    expect((await m2.post(`/conversations/${group.id}/messages`, { content: 'still here?' })).status).toBe(404);

    expect((await m1.post(`/conversations/${group.id}/leave`)).data).toEqual({ left: true });
    expect((await m1.get<Page<ConversationView>>('/conversations')).data.items.map((c) => c.id)).not.toContain(group.id);
    // System messages record membership changes.
    const types = (await history(owner, group.id)).map((m) => m.type);
    expect(types).toContain('SYSTEM');
  });
});

describe('realtime', () => {
  it('rejects unauthenticated and forged socket connections', async () => {
    const attempt = (auth: Record<string, unknown>) =>
      new Promise<string>((resolve) => {
        const s = connectSocket(ctx.url, { path: '/socket.io', transports: ['websocket'], auth, extraHeaders: { Origin: ORIGIN }, reconnection: false });
        s.once('connect', () => {
          s.disconnect();
          resolve('connected');
        });
        s.once('connect_error', (err) => resolve(`error:${err.message}`));
      });
    expect(await attempt({})).toMatch(/^error:/);
    expect(await attempt({ token: 'not.a.jwt' })).toMatch(/^error:/);
  });

  it('delivers new messages, typing, read receipts, edits and deletions live', async () => {
    const [a, b] = await friends();
    const conversation = await direct(a, b.user.id);
    const [sa, sb] = [await socket(a), await socket(b)];
    await new Promise<void>((resolve) => sb.emit('conversation:open', { conversationId: conversation.id }, () => resolve()));
    await new Promise<void>((resolve) => sa.emit('conversation:open', { conversationId: conversation.id }, () => resolve()));

    const incoming = nextEvent(sb, 'message:new');
    const echoed = nextEvent(sa, 'message:new');
    const sent = await send(a, conversation.id, { content: 'live hello', clientId: 'live-client-id-1' });
    const event = await incoming;
    expect(event.conversationId).toBe(conversation.id);
    // The recipient gets the message; the idempotency key is private to the sender,
    // whose other devices use it to reconcile the optimistic copy.
    expect(event.message).toMatchObject({ id: sent.id, content: 'live hello', clientId: null });
    expect((await echoed).message).toMatchObject({ id: sent.id, clientId: 'live-client-id-1' });

    const typing = nextEvent(sb, 'typing');
    sa.emit('typing', { conversationId: conversation.id, typing: true });
    expect(await typing).toEqual({ conversationId: conversation.id, userId: a.user.id, typing: true });

    const delivered = nextEvent(sa, 'conversation:delivered');
    await b.must('post', `/conversations/${conversation.id}/delivered`);
    expect(await delivered).toMatchObject({ conversationId: conversation.id, userId: b.user.id });
    expect((await history(a, conversation.id))[0]!.receipt).toBe('DELIVERED');

    const read = nextEvent(sa, 'conversation:read');
    await b.must('post', `/conversations/${conversation.id}/read`);
    expect(await read).toMatchObject({ conversationId: conversation.id, userId: b.user.id });

    const updated = nextEvent(sb, 'message:updated');
    await a.must('patch', `/messages/${sent.id}`, { content: 'live hello (edited)' });
    expect((await updated).message.content).toBe('live hello (edited)');

    const deleted = nextEvent(sb, 'message:deleted');
    await a.must('delete', `/messages/${sent.id}`);
    expect(await deleted).toEqual({ messageId: sent.id, conversationId: conversation.id });
  });

  it('does not let a socket join a conversation it is not a member of', async () => {
    const [a, b] = await friends();
    const eavesdropper = await signedIn(ctx);
    const conversation = await direct(a, b.user.id);
    const spy = await socket(eavesdropper);
    const ack = await new Promise<{ ok: boolean }>((resolve) => spy.emit('conversation:open', { conversationId: conversation.id }, resolve));
    expect(ack.ok).toBe(false);

    let leaked = false;
    spy.on('message:new', () => {
      leaked = true;
    });
    spy.on('typing', () => {
      leaked = true;
    });
    const sa = await socket(a);
    await new Promise<void>((resolve) => sa.emit('conversation:open', { conversationId: conversation.id }, () => resolve()));
    sa.emit('typing', { conversationId: conversation.id, typing: true });
    await send(a, conversation.id, { content: 'not for the spy' });
    await new Promise((r) => setTimeout(r, 400));
    expect(leaked).toBe(false);
  });

  it('reports presence, honouring the activity privacy setting', async () => {
    const [a, b] = await friends();
    const hidden = await signedIn(ctx);
    await follow(a, hidden.user);
    await follow(hidden, a.user);
    await hidden.patch('/users/me/privacy', { activityVisible: false });
    const sa = await socket(a);
    await socket(b);
    await socket(hidden);
    const online = await eventually(async () => {
      const res = await new Promise<{ online: string[] }>((resolve) => sa.emit('presence:query', { userIds: [b.user.id, hidden.user.id] }, resolve));
      return res.online.includes(b.user.id) ? res.online : null;
    }, 'presence of a connected friend');
    expect(online).toContain(b.user.id);
    expect(online).not.toContain(hidden.user.id);
  });

  it('pushes notifications live with the unread count, and drops the socket on logout', async () => {
    const author = await signedIn(ctx);
    const fan = await signedIn(ctx);
    const s = await socket(author);
    const created = await author.must('post', '/posts', { content: 'notify me live' });

    const pushed = nextEvent(s, 'notification:new');
    await fan.must('post', `/posts/${created.id}/like`);
    const event = await pushed;
    expect(event.notification).toMatchObject({ type: 'LIKE', actor: { id: fan.user.id } });
    expect(event.unreadCount).toBe(1);

    // A browser session's socket is cut the moment that session logs out.
    const user = await createUser();
    const b = browser(ctx);
    await b.post('/auth/login', { identifier: user.username, password: PASSWORD });
    const cookieSocket: TestSocket = connectSocket(ctx.url, {
      path: '/socket.io',
      transports: ['websocket'],
      extraHeaders: { Origin: ORIGIN, Cookie: `real_at=${b.cookie('real_at')}` },
      reconnection: false,
    });
    sockets.push(cookieSocket);
    await new Promise<void>((resolve, reject) => {
      cookieSocket.once('connect', () => resolve());
      cookieSocket.once('connect_error', reject);
    });
    const dropped = new Promise<string>((resolve) => cookieSocket.once('disconnect', resolve));
    await b.post('/auth/logout');
    expect(await dropped).toBeTruthy();
  });
});
