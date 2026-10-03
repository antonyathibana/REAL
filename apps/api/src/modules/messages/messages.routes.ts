import { z } from 'zod';
import {
  addMembersSchema,
  conversationsQuery,
  createConversationSchema,
  cursorQuery,
  editMessageSchema,
  forwardMessageSchema,
  idSchema,
  messageReactionSchema,
  messageSearchQuery,
  sendMessageSchema,
  updateConversationSchema,
} from '@app/types';
import { createModuleRouter, idParams } from '../../core/http';
import {
  addMembers,
  createGroupConversation,
  deleteMessage,
  editMessage,
  forwardMessage,
  getConversation,
  leaveConversation,
  listConversations,
  listMessages,
  markDelivered,
  markRead,
  openDirectConversation,
  reactToMessage,
  removeMember,
  requestCount,
  respondToRequest,
  searchMessages,
  sendMessage,
  totalUnread,
  updateConversation,
} from './messages.service';

const { router, route } = createModuleRouter('messages');

route({
  method: 'get',
  path: '/conversations',
  summary: 'Your conversations (inbox) or pending message requests',
  query: conversationsQuery,
  handler: ({ userId, query }) => listConversations(userId, query),
});

route({
  method: 'get',
  path: '/conversations/unread-count',
  summary: 'Unread messages in your inbox and number of pending requests',
  handler: async ({ userId }) => ({ unread: await totalUnread(userId), requests: await requestCount(userId) }),
});

route({
  method: 'post',
  path: '/conversations',
  summary: 'Open a direct chat or create a group',
  description: 'A direct chat with someone who does not follow you starts as a message request on their side.',
  verified: true,
  rateLimit: 'writeContent',
  body: createConversationSchema,
  status: 201,
  handler: ({ userId, body }) =>
    body.type === 'DIRECT' ? openDirectConversation(userId, body.userIds[0]!) : createGroupConversation(userId, body.title!, body.userIds),
});

route({
  method: 'get',
  path: '/conversations/:id',
  summary: 'One conversation',
  params: idParams,
  handler: ({ userId, params }) => getConversation(userId, params.id),
});

route({
  method: 'patch',
  path: '/conversations/:id',
  summary: 'Rename a group, or mute / unmute a conversation',
  params: idParams,
  body: updateConversationSchema,
  handler: ({ userId, params, body }) => updateConversation(userId, params.id, body),
});

route({
  method: 'post',
  path: '/conversations/:id/accept',
  summary: 'Accept a message request',
  params: idParams,
  handler: async ({ userId, params }) => {
    await respondToRequest(userId, params.id, true);
    return getConversation(userId, params.id);
  },
});

route({
  method: 'post',
  path: '/conversations/:id/decline',
  summary: 'Decline a message request',
  params: idParams,
  handler: async ({ userId, params }) => {
    await respondToRequest(userId, params.id, false);
    return { declined: true };
  },
});

route({
  method: 'post',
  path: '/conversations/:id/leave',
  summary: 'Leave a conversation',
  params: idParams,
  handler: async ({ userId, params }) => {
    await leaveConversation(userId, params.id);
    return { left: true };
  },
});

route({
  method: 'post',
  path: '/conversations/:id/members',
  summary: 'Add people to a group (owner / admins)',
  verified: true,
  params: idParams,
  body: addMembersSchema,
  handler: ({ userId, params, body }) => addMembers(userId, params.id, body.userIds),
});

route({
  method: 'delete',
  path: '/conversations/:id/members/:userId',
  summary: 'Remove someone from a group (owner / admins)',
  params: z.object({ id: idSchema, userId: idSchema }),
  handler: async ({ userId, params }) => {
    await removeMember(userId, params.id, params.userId);
    return { removed: true };
  },
});

route({
  method: 'get',
  path: '/conversations/:id/messages',
  summary: 'Messages in a conversation, newest first',
  params: idParams,
  query: cursorQuery,
  handler: ({ userId, params, query }) => listMessages(userId, params.id, query),
});

route({
  method: 'post',
  path: '/conversations/:id/messages',
  summary: 'Send a message (text, media, file, voice note, reply)',
  description: 'Pass a `clientId` to make retries idempotent.',
  verified: true,
  rateLimit: 'message',
  params: idParams,
  body: sendMessageSchema,
  status: 201,
  handler: ({ userId, params, body }) => sendMessage(userId, params.id, body),
});

route({
  method: 'post',
  path: '/conversations/:id/delivered',
  summary: 'Acknowledge that new messages reached this device',
  params: idParams,
  handler: async ({ userId, params }) => {
    await markDelivered(userId, params.id);
    return { delivered: true };
  },
});

route({
  method: 'post',
  path: '/conversations/:id/read',
  summary: 'Mark a conversation as read',
  params: idParams,
  handler: ({ userId, params }) => markRead(userId, params.id),
});

route({
  method: 'get',
  path: '/messages/search',
  summary: 'Search your own messages',
  rateLimit: 'search',
  query: messageSearchQuery,
  handler: ({ userId, query }) => searchMessages(userId, query),
});

route({
  method: 'patch',
  path: '/messages/:id',
  summary: 'Edit your message (within the edit window)',
  rateLimit: 'message',
  params: idParams,
  body: editMessageSchema,
  handler: ({ userId, params, body }) => editMessage(userId, params.id, body.content),
});

route({
  method: 'delete',
  path: '/messages/:id',
  summary: 'Delete your message for everyone',
  params: idParams,
  handler: async ({ userId, params }) => {
    await deleteMessage(userId, params.id);
    return { deleted: true };
  },
});

route({
  method: 'put',
  path: '/messages/:id/reaction',
  summary: 'React to a message with an emoji',
  params: idParams,
  body: messageReactionSchema,
  handler: async ({ userId, params, body }) => {
    await reactToMessage(userId, params.id, body.emoji);
    return { emoji: body.emoji };
  },
});

route({
  method: 'delete',
  path: '/messages/:id/reaction',
  summary: 'Remove your reaction from a message',
  params: idParams,
  handler: async ({ userId, params }) => {
    await reactToMessage(userId, params.id, null);
    return { emoji: null };
  },
});

route({
  method: 'post',
  path: '/messages/:id/forward',
  summary: 'Forward a message to other conversations',
  verified: true,
  rateLimit: 'message',
  params: idParams,
  body: forwardMessageSchema,
  handler: ({ userId, params, body }) => forwardMessage(userId, params.id, body.conversationIds),
});

export const messagesRouter = router;
