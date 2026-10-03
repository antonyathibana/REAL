import { useEffect, useRef } from 'react';
import { Animated, Pressable, StyleSheet, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { compactCount } from '../lib/format';
import { useReducedMotion } from '../lib/motion';
import { YELLOW, useTheme } from '../theme';

/**
 * The one heart used everywhere in REAL (posts, comments, chat, profiles).
 *
 *   inactive: outline in the text colour
 *   active:   filled yellow, with a dark outline on light surfaces so it stays
 *             visible (yellow on white alone is too faint)
 *   tap:      scale 1.0 -> 1.20 -> 0.95 -> 1.0 with a brief yellow glow;
 *             Reduce Motion keeps only a small fade
 *
 * State is never shown by colour alone: the icon also changes from outline to
 * filled, and the accessibility state says "selected".
 */
export function HeartIcon({ active, size = 20, color }: { active: boolean; size?: number; color?: string }) {
  const { colors, dark } = useTheme();
  if (!active) return <Ionicons name="heart-outline" size={size} color={color ?? colors.text} />;
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <Ionicons name="heart" size={size} color={YELLOW} />
      {dark ? null : (
        <View style={[StyleSheet.absoluteFill, { alignItems: 'center', justifyContent: 'center' }]}>
          <Ionicons name="heart-outline" size={size} color={colors.heartStroke} />
        </View>
      )}
    </View>
  );
}

export function HeartButton({
  active,
  count,
  onPress,
  size = 20,
  label,
}: {
  active: boolean;
  count?: number | null;
  onPress: () => void;
  size?: number;
  /** Accessibility label, e.g. "Like post". */
  label: string;
}) {
  const { colors } = useTheme();
  const reduceMotion = useReducedMotion();
  const scale = useRef(new Animated.Value(1)).current;
  const glow = useRef(new Animated.Value(0)).current;
  const previous = useRef(active);

  useEffect(() => {
    const becameActive = active && !previous.current;
    previous.current = active;
    if (!becameActive) return;
    if (reduceMotion) {
      scale.setValue(0.9);
      Animated.timing(scale, { toValue: 1, duration: 180, useNativeDriver: true }).start();
      return;
    }
    scale.setValue(1);
    glow.setValue(0);
    Animated.parallel([
      Animated.sequence([
        Animated.timing(scale, { toValue: 1.2, duration: 110, useNativeDriver: true }),
        Animated.timing(scale, { toValue: 0.95, duration: 110, useNativeDriver: true }),
        Animated.timing(scale, { toValue: 1, duration: 120, useNativeDriver: true }),
      ]),
      Animated.timing(glow, { toValue: 1, duration: 420, useNativeDriver: true }),
    ]).start();
  }, [active, reduceMotion, scale, glow]);

  const glowScale = glow.interpolate({ inputRange: [0, 1], outputRange: [0.6, 1.9] });
  const glowOpacity = glow.interpolate({ inputRange: [0, 0.25, 1], outputRange: [0, 0.45, 0] });

  return (
    <Pressable
      onPress={onPress}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active }}
      style={({ pressed }) => [styles.button, pressed && { opacity: 0.7 }]}
    >
      <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
        <Animated.View
          pointerEvents="none"
          style={[
            styles.glow,
            { width: size, height: size, borderRadius: size / 2, opacity: glowOpacity, transform: [{ scale: glowScale }] },
          ]}
        />
        <Animated.View style={{ transform: [{ scale }] }}>
          <HeartIcon active={active} size={size} color={colors.textMuted} />
        </Animated.View>
      </View>
      {count ? <Text style={[styles.count, { color: active ? colors.text : colors.textMuted }]}>{compactCount(count)}</Text> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingVertical: 4, minWidth: 44 },
  glow: { position: 'absolute', backgroundColor: YELLOW },
  count: { fontSize: 13, fontWeight: '600' },
});
