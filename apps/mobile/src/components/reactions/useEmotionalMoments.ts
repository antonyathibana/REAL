import { useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo } from 'react-native';
import { detectReaction, type ReactionDef } from '../../lib/reactions';

export interface Moment {
  key: string;
  messageId: string;
  reaction: ReactionDef;
  mine: boolean;
}

interface MessageLike {
  id: string;
  content: string;
  deleted: boolean;
  sender: { id: string } | null;
}

/**
 * Decides when a chat message becomes a shared emotional moment.
 *
 *  - Only messages that ARRIVE while the conversation is open count: history
 *    is never replayed when a chat is opened.
 *  - The sender sees it when their message lands; the receiver sees it when
 *    the same message reaches them. Both run the same deterministic detector,
 *    so both see the same reaction.
 *  - One moment at a time: anything that arrives mid-celebration does not
 *    start a second, overlapping one.
 *
 * `messages` is newest first, as the API returns them.
 */
export function useEmotionalMoments(messages: MessageLike[] | undefined, myId: string | undefined) {
  const seen = useRef<Set<string> | null>(null);
  const [moment, setMoment] = useState<Moment | null>(null);
  const playing = useRef(false);

  useEffect(() => {
    if (!messages || !myId) return;
    if (seen.current === null) {
      seen.current = new Set(messages.map((m) => m.id));
      return;
    }
    const arrived = messages.filter((m) => !seen.current!.has(m.id));
    if (arrived.length === 0) return;
    for (const m of arrived) seen.current.add(m.id);
    if (playing.current) return;
    // The newest arrival that earns a reaction.
    for (const m of arrived) {
      if (m.deleted) continue;
      const match = detectReaction(m.content);
      if (!match) continue;
      playing.current = true;
      setMoment({ key: `${m.id}:${Date.now()}`, messageId: m.id, reaction: match.reaction, mine: m.sender?.id === myId });
      AccessibilityInfo.announceForAccessibility(`${match.reaction.label}!`);
      break;
    }
  }, [messages, myId]);

  const finish = useCallback(() => {
    playing.current = false;
    setMoment(null);
  }, []);

  return { moment, finish };
}
