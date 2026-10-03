import { useEffect, useRef } from 'react';
import { Animated, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { create } from 'zustand';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useReducedMotion } from '../lib/motion';
import { radius, space, useTheme } from '../theme';
import type { IconName } from './ui';

export interface SheetAction {
  label: string;
  icon: IconName;
  onPress: () => void;
  /** Destructive actions are marked by wording and icon, never by colour. */
  destructive?: boolean;
}

interface SheetState {
  title: string | null;
  message: string | null;
  actions: SheetAction[];
  open: boolean;
  show: (title: string | null, actions: SheetAction[], message?: string | null) => void;
  close: () => void;
}

const useSheet = create<SheetState>((set) => ({
  title: null,
  message: null,
  actions: [],
  open: false,
  show: (title, actions, message = null) => set({ title, actions, message, open: true }),
  close: () => set({ open: false }),
}));

/** Open the bottom sheet from anywhere: `showSheet('Post', [{ label, icon, onPress }])`. */
export const showSheet = (title: string | null, actions: SheetAction[], message?: string) =>
  useSheet.getState().show(title, actions, message);

/**
 * Ask before something that cannot be undone. REAL's own monochrome sheet,
 * not a system alert (which would paint "Delete" red on iOS).
 */
export function confirmSheet({
  title,
  message,
  confirmLabel,
  icon,
  onConfirm,
}: {
  title: string;
  message?: string;
  confirmLabel: string;
  icon: IconName;
  onConfirm: () => void;
}) {
  showSheet(title, [{ label: confirmLabel, icon, destructive: true, onPress: onConfirm }], message);
}

/** Mounted once in the root layout. */
export function ActionSheetHost() {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const reduceMotion = useReducedMotion();
  const { open, title, message, actions, close } = useSheet();
  const slide = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!open) return;
    slide.setValue(reduceMotion ? 1 : 0);
    if (!reduceMotion) Animated.timing(slide, { toValue: 1, duration: 220, useNativeDriver: true }).start();
  }, [open, reduceMotion, slide]);

  const translateY = slide.interpolate({ inputRange: [0, 1], outputRange: [320, 0] });
  const run = (action: SheetAction) => {
    close();
    // Let the sheet close before a follow-up (a confirm, a navigation) opens.
    setTimeout(action.onPress, 120);
  };

  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={close} statusBarTranslucent>
      <Pressable style={[styles.scrim, { backgroundColor: colors.scrim }]} onPress={close} accessibilityLabel="Close" />
      <Animated.View
        style={[
          styles.sheet,
          { backgroundColor: colors.surface, paddingBottom: insets.bottom + space.md, transform: [{ translateY }] },
        ]}
        accessibilityViewIsModal
      >
        <View style={[styles.grabber, { backgroundColor: colors.border }]} />
        {title ? <Text style={[styles.title, { color: message ? colors.text : colors.textMuted }, message ? styles.titleStrong : null]}>{title}</Text> : null}
        {message ? <Text style={[styles.message, { color: colors.textMuted }]}>{message}</Text> : null}
        {actions.map((action) => (
          <Pressable
            key={action.label}
            onPress={() => run(action)}
            accessibilityRole="button"
            accessibilityLabel={action.label}
            style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.surfaceMuted }]}
          >
            <Ionicons name={action.icon} size={22} color={colors.text} />
            <Text style={[styles.label, { color: colors.text, fontWeight: action.destructive ? '800' : '600' }]}>{action.label}</Text>
          </Pressable>
        ))}
        <Pressable
          onPress={close}
          accessibilityRole="button"
          style={({ pressed }) => [styles.cancel, { borderColor: colors.border }, pressed && { backgroundColor: colors.surfaceMuted }]}
        >
          <Text style={[styles.label, { color: colors.text, textAlign: 'center' }]}>Cancel</Text>
        </Pressable>
      </Animated.View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  scrim: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    paddingTop: space.sm,
    paddingHorizontal: space.md,
  },
  grabber: { alignSelf: 'center', width: 40, height: 4, borderRadius: 2, marginBottom: space.sm },
  title: { fontSize: 13, fontWeight: '700', textAlign: 'center', paddingVertical: space.sm },
  titleStrong: { fontSize: 17, fontWeight: '800', paddingBottom: 2 },
  message: { fontSize: 14, lineHeight: 20, textAlign: 'center', paddingHorizontal: space.lg, paddingBottom: space.md },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.lg, paddingHorizontal: space.md, paddingVertical: 15, borderRadius: radius.md },
  label: { fontSize: 16, flex: 1 },
  cancel: { marginTop: space.sm, paddingVertical: 14, borderRadius: radius.md, borderWidth: StyleSheet.hairlineWidth },
});
