import { StyleSheet, View } from 'react-native';
import { useReducedMotion } from '../../lib/motion';
import { ReactionEffect } from './ReactionEffect';
import type { Moment } from './useEmotionalMoments';

/** The moment is centred this far above the bubble, so the big heart never covers the message. */
const LIFT = 44;

export interface BubbleBox {
  /** Bubble width and height, from its onLayout. */
  width: number;
  height: number;
}

/**
 * Plays a moment around the newest message of a chat. New messages land at the
 * bottom of the conversation, so the effect is anchored on the top edge of that
 * bubble, on the sender's side; the sprinkle then rises over the conversation
 * and drifts toward the middle of the screen. Never blocks touches.
 */
export function MomentOverlay({
  moment,
  bubble,
  containerWidth,
  sidePadding,
  bottomOffset,
  onDone,
}: {
  moment: Moment | null;
  bubble: BubbleBox | undefined;
  containerWidth: number;
  /** Horizontal padding of the list, so the anchor lines up with the bubble. */
  sidePadding: number;
  /** Distance from the list's bottom edge to the newest bubble's bottom edge. */
  bottomOffset: number;
  onDone: () => void;
}) {
  const reduceMotion = useReducedMotion();
  if (!moment || containerWidth === 0) return null;
  const box = bubble ?? { width: 160, height: 40 };
  const rawX = moment.mine ? containerWidth - sidePadding - box.width / 2 : sidePadding + box.width / 2;
  const x = Math.max(48, Math.min(containerWidth - 48, rawX));
  const drift = (containerWidth / 2 - x) * 0.8;
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <View style={{ position: 'absolute', left: x, bottom: bottomOffset + box.height + LIFT, width: 0, height: 0, overflow: 'visible' }}>
        <ReactionEffect key={moment.key} reaction={moment.reaction} reduceMotion={reduceMotion} drift={drift} onDone={onDone} />
      </View>
    </View>
  );
}
