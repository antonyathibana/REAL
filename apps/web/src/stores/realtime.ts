import { create } from 'zustand';

/** Ephemeral realtime state: who is online, who is typing, connection status. */
interface RealtimeState {
  connected: boolean;
  setConnected: (connected: boolean) => void;

  online: Record<string, boolean>;
  setOnline: (userIds: string[], online: boolean) => void;
  replaceOnline: (queried: string[], online: string[]) => void;

  /** conversationId -> userId -> expiry timestamp */
  typing: Record<string, Record<string, number>>;
  setTyping: (conversationId: string, userId: string, typing: boolean) => void;
  pruneTyping: () => void;
}

const TYPING_TTL_MS = 6000;

export const useRealtime = create<RealtimeState>((set) => ({
  connected: false,
  setConnected: (connected) => set({ connected }),

  online: {},
  setOnline: (userIds, online) =>
    set((s) => ({ online: { ...s.online, ...Object.fromEntries(userIds.map((id) => [id, online])) } })),
  replaceOnline: (queried, online) =>
    set((s) => {
      const set_ = new Set(online);
      return { online: { ...s.online, ...Object.fromEntries(queried.map((id) => [id, set_.has(id)])) } };
    }),

  typing: {},
  setTyping: (conversationId, userId, typing) =>
    set((s) => {
      const current = { ...(s.typing[conversationId] ?? {}) };
      if (typing) current[userId] = Date.now() + TYPING_TTL_MS;
      else delete current[userId];
      return { typing: { ...s.typing, [conversationId]: current } };
    }),
  pruneTyping: () =>
    set((s) => {
      const now = Date.now();
      let changed = false;
      const next: RealtimeState['typing'] = {};
      for (const [conversationId, users] of Object.entries(s.typing)) {
        const alive = Object.fromEntries(Object.entries(users).filter(([, expiry]) => expiry > now));
        if (Object.keys(alive).length !== Object.keys(users).length) changed = true;
        next[conversationId] = alive;
      }
      return changed ? { typing: next } : s;
    }),
}));
