import { useEffect, useRef } from 'react';
import { AccessibilityInfo, Animated, StyleSheet, Text } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { create } from 'zustand';
import Ionicons from '@expo/vector-icons/Ionicons';
import { errorMessage } from '../lib/api';
import { space, useTheme } from '../theme';
import type { IconName } from './ui';

interface ToastState {
  message: string | null;
  icon: IconName;
  key: number;
  show: (message: string, icon?: IconName) => void;
  hide: () => void;
}

const useToastStore = create<ToastState>((set) => ({
  message: null,
  icon: 'checkmark-circle',
  key: 0,
  show: (message, icon = 'checkmark-circle') => set((s) => ({ message, icon, key: s.key + 1 })),
  hide: () => set({ message: null }),
}));

/** Brief, quiet confirmation of a successful action ("Post shared", "Report sent"). */
export const toast = (message: string, icon?: IconName) => useToastStore.getState().show(message, icon);

/** A failure, said plainly with an icon: REAL's monochrome alternative to a system alert. */
export const toastError = (title: string, err: unknown) =>
  useToastStore.getState().show(`${title}. ${errorMessage(err)}`, 'alert-circle');

export function ToastHost() {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { message, icon, key, hide } = useToastStore();
  const opacity = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!message) return;
    AccessibilityInfo.announceForAccessibility(message);
    opacity.setValue(0);
    const animation = Animated.sequence([
      Animated.timing(opacity, { toValue: 1, duration: 160, useNativeDriver: true }),
      Animated.delay(message.length > 40 ? 3200 : 1800),
      Animated.timing(opacity, { toValue: 0, duration: 220, useNativeDriver: true }),
    ]);
    animation.start(({ finished }) => {
      if (finished) hide();
    });
    return () => animation.stop();
  }, [message, key, hide, opacity]);

  if (!message) return null;
  const translateY = opacity.interpolate({ inputRange: [0, 1], outputRange: [8, 0] });
  return (
    <Animated.View
      pointerEvents="none"
      style={[styles.toast, { top: insets.top + space.sm, backgroundColor: colors.fill, opacity, transform: [{ translateY }] }]}
    >
      <Ionicons name={icon} size={18} color={colors.onFill} />
      <Text style={[styles.text, { color: colors.onFill }]} numberOfLines={3}>
        {message}
      </Text>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  toast: {
    position: 'absolute',
    alignSelf: 'center',
    maxWidth: '90%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    borderRadius: 22,
    elevation: 6,
    shadowColor: '#000000',
    shadowOpacity: 0.18,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
  },
  text: { fontSize: 14, fontWeight: '700', flexShrink: 1 },
});
