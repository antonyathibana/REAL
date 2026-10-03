import { memo, useRef } from 'react';
import { Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import type { MessageView } from '@app/types';
import { timeAgo } from '../../lib/format';
import { detectReaction } from '../../lib/reactions';
import { YELLOW, radius, space, useTheme } from '../../theme';
import { HeartIcon } from '../Heart';

const HEART = '❤️';

/**
 * One chat message. Monochrome bubbles: in light mode yours is black with white
 * text and theirs is light grey; in dark mode yours is white with black text.
 * Double-tap hearts a message (shown as REAL's yellow heart, never a red emoji);
 * long-press opens the message's options. A message that earned an emotional
 * moment keeps a small yellow mark beside its time.
 */
export const MessageBubble = memo(function MessageBubble({
  message,
  mine,
  groupedWithNext,
  onHeart,
  onOptions,
  onBubbleLayout,
}: {
  message: MessageView;
  mine: boolean;
  /** The next message (just below) is from the same sender: tighten spacing, hide the time. */
  groupedWithNext: boolean;
  onHeart: (message: MessageView) => void;
  onOptions: (message: MessageView) => void;
  onBubbleLayout?: (id: string, width: number, height: number) => void;
}) {
  const { colors } = useTheme();
  const lastTap = useRef(0);

  if (message.type === 'SYSTEM') {
    return <Text style={[styles.system, { color: colors.textMuted }]}>{message.content}</Text>;
  }

  const text = message.deleted ? 'Message deleted' : message.content || (message.media.length ? 'Attachment' : '');
  const hearts = message.reactions.find((r) => r.emoji === HEART);
  const others = message.reactions.filter((r) => r.emoji !== HEART);
  const moment = message.deleted ? null : detectReaction(message.content);
  const bubbleBg = mine ? colors.fill : colors.surfaceMuted;
  const bubbleFg = mine ? colors.onFill : colors.text;

  const onPress = () => {
    const now = Date.now();
    if (now - lastTap.current < 300 && !message.deleted) {
      lastTap.current = 0;
      onHeart(message);
    } else {
      lastTap.current = now;
    }
  };

  const onLayout = (e: LayoutChangeEvent) => onBubbleLayout?.(message.id, e.nativeEvent.layout.width, e.nativeEvent.layout.height);

  return (
    <View style={[styles.row, mine ? styles.mineRow : styles.theirRow, { marginTop: groupedWithNext ? 2 : space.sm }]}>
      <Pressable
        onPress={onPress}
        onLongPress={() => onOptions(message)}
        delayLongPress={320}
        onLayout={onLayout}
        accessibilityRole="text"
        accessibilityLabel={`${mine ? 'You' : (message.sender?.displayName ?? 'Someone')}: ${text}. ${timeAgo(message.createdAt)}${
          hearts ? `. ${hearts.count} heart${hearts.count === 1 ? '' : 's'}` : ''
        }${moment ? `. ${moment.reaction.label} moment` : ''}`}
        accessibilityActions={[
          { name: 'heart', label: hearts?.mine ? 'Remove heart' : 'Heart' },
          { name: 'options', label: 'More options' },
        ]}
        onAccessibilityAction={(e) => (e.nativeEvent.actionName === 'heart' ? onHeart(message) : onOptions(message))}
        style={[
          styles.bubble,
          { backgroundColor: bubbleBg },
          mine ? { borderBottomRightRadius: groupedWithNext ? radius.lg : 6 } : { borderBottomLeftRadius: groupedWithNext ? radius.lg : 6 },
        ]}
      >
        {message.replyTo ? (
          <View style={[styles.reply, { borderLeftColor: bubbleFg }]}>
            <Text style={[styles.replyText, { color: bubbleFg }]} numberOfLines={2}>
              {message.replyTo.senderName}: {message.replyTo.excerpt}
            </Text>
          </View>
        ) : null}
        <Text style={[styles.text, { color: bubbleFg, fontStyle: message.deleted ? 'italic' : 'normal', opacity: message.deleted ? 0.7 : 1 }]}>
          {text}
        </Text>
      </Pressable>

      {hearts || others.length ? (
        <View style={[styles.reactions, mine ? { alignSelf: 'flex-end' } : { alignSelf: 'flex-start' }, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          {hearts ? (
            <View style={styles.reactionItem}>
              <HeartIcon active size={13} />
              {hearts.count > 1 ? <Text style={[styles.reactionCount, { color: colors.text }]}>{hearts.count}</Text> : null}
            </View>
          ) : null}
          {others.map((r) => (
            <View key={r.emoji} style={styles.reactionItem}>
              <Text style={{ fontSize: 12 }}>{r.emoji}</Text>
              {r.count > 1 ? <Text style={[styles.reactionCount, { color: colors.text }]}>{r.count}</Text> : null}
            </View>
          ))}
        </View>
      ) : null}

      {groupedWithNext ? null : (
        <View style={[styles.meta, mine ? { justifyContent: 'flex-end' } : null]}>
          {moment ? <Ionicons name={moment.reaction.glyph} size={12} color={YELLOW} /> : null}
          <Text style={[styles.time, { color: colors.textMuted }]}>
            {timeAgo(message.createdAt)}
            {mine && message.receipt === 'READ' ? ' · Seen' : mine && message.receipt === 'DELIVERED' ? ' · Delivered' : ''}
            {message.editedAt ? ' · edited' : ''}
          </Text>
        </View>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  system: { textAlign: 'center', fontSize: 12, marginVertical: space.md },
  row: { maxWidth: '82%' },
  mineRow: { alignSelf: 'flex-end', alignItems: 'flex-end' },
  theirRow: { alignSelf: 'flex-start', alignItems: 'flex-start' },
  bubble: { borderRadius: radius.lg, paddingHorizontal: 14, paddingVertical: 9, gap: 4 },
  text: { fontSize: 15.5, lineHeight: 21 },
  reply: { borderLeftWidth: 2, paddingLeft: 8, opacity: 0.75 },
  replyText: { fontSize: 12.5 },
  reactions: {
    flexDirection: 'row',
    gap: 6,
    marginTop: -6,
    marginHorizontal: 8,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
  reactionItem: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  reactionCount: { fontSize: 11, fontWeight: '700' },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 3, paddingHorizontal: 4 },
  time: { fontSize: 11 },
});
