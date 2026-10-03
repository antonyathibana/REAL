import { useState, type ComponentProps, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { SafeAreaView, type Edge } from 'react-native-safe-area-context';
import { Image } from 'expo-image';
import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { mediaUrl } from '../lib/config';
import { initials } from '../lib/format';
import { avatarShades, radius, space, type, useTheme } from '../theme';

export type IconName = ComponentProps<typeof Ionicons>['name'];

export function Icon({ name, size = 22, color }: { name: IconName; size?: number; color?: string }) {
  const { colors } = useTheme();
  return <Ionicons name={name} size={size} color={color ?? colors.text} />;
}

// ------------------------------------------------------------------ layout --

export function Screen({
  children,
  edges = ['top'],
  style,
}: {
  children: ReactNode;
  edges?: Edge[];
  style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useTheme();
  return (
    <SafeAreaView edges={edges} style={[{ flex: 1, backgroundColor: colors.bg }, style]}>
      {children}
    </SafeAreaView>
  );
}

/** Top navigation: optional back button, centred title, actions on the right. */
export function Header({
  title,
  subtitle,
  back = false,
  left,
  right,
  border = true,
}: {
  title?: string;
  subtitle?: string;
  back?: boolean;
  left?: ReactNode;
  right?: ReactNode;
  border?: boolean;
}) {
  const { colors } = useTheme();
  return (
    <View style={[styles.header, { backgroundColor: colors.bg }, border && { borderBottomColor: colors.border, borderBottomWidth: StyleSheet.hairlineWidth }]}>
      <View style={styles.headerSide}>
        {back ? (
          <IconButton
            name="chevron-back"
            label="Back"
            onPress={() => (router.canGoBack() ? router.back() : router.replace('/home'))}
          />
        ) : null}
        {left}
      </View>
      <View style={styles.headerTitle}>
        {title ? (
          <Text numberOfLines={1} style={[type.heading, { color: colors.text }]} accessibilityRole="header">
            {title}
          </Text>
        ) : null}
        {subtitle ? (
          <Text numberOfLines={1} style={[type.small, { color: colors.textMuted }]}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      <View style={[styles.headerSide, { justifyContent: 'flex-end' }]}>{right}</View>
    </View>
  );
}

export function IconButton({
  name,
  label,
  onPress,
  color,
  size = 24,
  badge,
}: {
  name: IconName;
  label: string;
  onPress: () => void;
  color?: string;
  size?: number;
  badge?: number;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={badge ? `${label}, ${badge} new` : label}
      hitSlop={8}
      style={({ pressed }) => [styles.iconButton, pressed && { opacity: 0.55 }]}
    >
      <Ionicons name={name} size={size} color={color ?? colors.text} />
      {badge ? <CountBadge count={badge} style={styles.iconBadge} /> : null}
    </Pressable>
  );
}

/** Unread counts: monochrome, inverted against the surface. */
export function CountBadge({ count, style }: { count: number; style?: StyleProp<ViewStyle> }) {
  const { colors } = useTheme();
  if (count <= 0) return null;
  return (
    <View style={[styles.badge, { backgroundColor: colors.fill, borderColor: colors.bg }, style]}>
      <Text style={[styles.badgeText, { color: colors.onFill }]}>{count > 99 ? '99+' : count}</Text>
    </View>
  );
}

/** Verified-student mark: shape, not colour, carries the meaning. */
export function VerifiedBadge({ size = 15, label = 'Verified' }: { size?: number; label?: string }) {
  const { colors } = useTheme();
  return (
    <View accessible accessibilityLabel={label}>
      <Ionicons name="checkmark-circle" size={size} color={colors.text} />
    </View>
  );
}

// ------------------------------------------------------------------- text --

export function Title({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) {
  const { colors } = useTheme();
  return (
    <Text style={[type.display, { color: colors.text }, style]} accessibilityRole="header">
      {children}
    </Text>
  );
}

export function Body({
  children,
  muted = false,
  style,
  numberOfLines,
}: {
  children: ReactNode;
  muted?: boolean;
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
}) {
  const { colors } = useTheme();
  return (
    <Text numberOfLines={numberOfLines} style={[type.body, { color: muted ? colors.textMuted : colors.text }, style]}>
      {children}
    </Text>
  );
}

export function SectionTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  const { colors } = useTheme();
  return (
    <View style={styles.sectionTitle}>
      <Text style={[type.heading, { color: colors.text }]} accessibilityRole="header">
        {children}
      </Text>
      {action}
    </View>
  );
}

// ----------------------------------------------------------------- inputs --

type ButtonVariant = 'primary' | 'secondary' | 'ghost';

export function Button({
  title,
  onPress,
  variant = 'primary',
  loading = false,
  disabled = false,
  icon,
  style,
  small = false,
}: {
  title: string;
  onPress: () => void;
  variant?: ButtonVariant;
  loading?: boolean;
  disabled?: boolean;
  icon?: IconName;
  style?: StyleProp<ViewStyle>;
  small?: boolean;
}) {
  const { colors } = useTheme();
  const palette: Record<ButtonVariant, { bg: string; fg: string; border: string }> = {
    primary: { bg: colors.fill, fg: colors.onFill, border: colors.fill },
    secondary: { bg: colors.surface, fg: colors.text, border: colors.border },
    ghost: { bg: 'transparent', fg: colors.text, border: 'transparent' },
  };
  const p = palette[variant];
  const inactive = disabled || loading;
  return (
    <Pressable
      onPress={onPress}
      disabled={inactive}
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ disabled: inactive, busy: loading }}
      style={({ pressed }) => [
        styles.button,
        small && styles.buttonSmall,
        { backgroundColor: p.bg, borderColor: p.border, opacity: disabled ? 0.4 : pressed ? 0.75 : 1 },
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={p.fg} />
      ) : (
        <View style={styles.buttonInner}>
          {icon ? <Ionicons name={icon} size={small ? 16 : 18} color={p.fg} /> : null}
          <Text style={[styles.buttonText, small && styles.buttonTextSmall, { color: p.fg }]}>{title}</Text>
        </View>
      )}
    </Pressable>
  );
}

export function TextField({
  label,
  error,
  hint,
  style,
  ...input
}: TextInputProps & { label?: string; error?: string | null; hint?: string }) {
  const { colors } = useTheme();
  const [focused, setFocused] = useState(false);
  return (
    <View style={[styles.field, style as StyleProp<ViewStyle>]}>
      {label ? <Text style={[styles.label, { color: colors.text }]}>{label}</Text> : null}
      <TextInput
        placeholderTextColor={colors.textMuted}
        selectionColor={colors.text}
        cursorColor={colors.text}
        {...input}
        accessibilityLabel={input.accessibilityLabel ?? label}
        onFocus={(e) => {
          setFocused(true);
          input.onFocus?.(e);
        }}
        onBlur={(e) => {
          setFocused(false);
          input.onBlur?.(e);
        }}
        style={[
          styles.input,
          {
            color: colors.text,
            backgroundColor: colors.surfaceMuted,
            borderColor: error || focused ? colors.text : 'transparent',
            borderWidth: error ? 2 : 1.5,
          },
          input.multiline && styles.inputMultiline,
        ]}
      />
      {error ? (
        <View style={styles.fieldNote} accessibilityLiveRegion="polite">
          <Ionicons name="alert-circle" size={15} color={colors.text} />
          <Text style={[type.small, { color: colors.text, fontWeight: '600', flex: 1 }]}>{error}</Text>
        </View>
      ) : hint ? (
        <Text style={[type.small, { color: colors.textMuted }]}>{hint}</Text>
      ) : null}
    </View>
  );
}

/** A form-level problem. Monochrome: the icon and wording carry the meaning. */
export function ErrorText({ children }: { children: ReactNode }) {
  const { colors } = useTheme();
  if (!children) return null;
  return (
    <View style={[styles.errorBox, { backgroundColor: colors.surfaceMuted, borderColor: colors.text }]} accessibilityRole="alert">
      <Ionicons name="alert-circle" size={18} color={colors.text} />
      <Text style={[type.body, { color: colors.text, flex: 1 }]} accessibilityLiveRegion="polite">
        {children}
      </Text>
    </View>
  );
}

/** A row of mutually exclusive options (feed modes, inbox folders). */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
}: {
  options: { value: T; label: string; badge?: number }[];
  value: T;
  onChange: (value: T) => void;
}) {
  const { colors } = useTheme();
  return (
    <View style={[styles.segmented, { borderBottomColor: colors.border }]} accessibilityRole="tablist">
      {options.map((option) => {
        const active = option.value === value;
        return (
          <Pressable
            key={option.value}
            onPress={() => onChange(option.value)}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            style={styles.segment}
          >
            <View style={styles.segmentInner}>
              <Text style={[styles.segmentText, { color: active ? colors.text : colors.textMuted }]}>{option.label}</Text>
              {option.badge ? <CountBadge count={option.badge} style={{ marginLeft: 6 }} /> : null}
            </View>
            <View style={[styles.segmentBar, { backgroundColor: active ? colors.text : 'transparent' }]} />
          </Pressable>
        );
      })}
    </View>
  );
}

export function Chip({ label, selected, onPress, icon }: { label: string; selected: boolean; onPress: () => void; icon?: IconName }) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      style={({ pressed }) => [
        styles.chip,
        { borderColor: selected ? colors.fill : colors.border, backgroundColor: selected ? colors.fill : colors.surface },
        pressed && { opacity: 0.75 },
      ]}
    >
      {icon ? <Ionicons name={icon} size={15} color={selected ? colors.onFill : colors.text} /> : null}
      <Text style={[styles.chipText, { color: selected ? colors.onFill : colors.text }]}>{label}</Text>
    </Pressable>
  );
}

// ------------------------------------------------------------------ people --

function shadeFor(seed: string, dark: boolean): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  const shades = dark ? avatarShades.dark : avatarShades.light;
  return shades[Math.abs(hash) % shades.length];
}

export function Avatar({
  name,
  url,
  seed,
  size = 40,
  ring = false,
}: {
  name: string;
  url: string | null;
  seed: string;
  size?: number;
  /** A thin outline, for avatars over busy backgrounds. */
  ring?: boolean;
}) {
  const { colors, dark } = useTheme();
  const [failed, setFailed] = useState(false);
  const source = mediaUrl(url);
  const shape = { width: size, height: size, borderRadius: size / 2 };
  const outline = ring ? { borderWidth: 2, borderColor: colors.bg } : null;
  if (source && !failed) {
    return (
      <Image
        source={{ uri: source }}
        style={[shape, outline, { backgroundColor: colors.surfaceMuted }]}
        contentFit="cover"
        onError={() => setFailed(true)}
        accessibilityLabel={`${name}'s photo`}
      />
    );
  }
  return (
    <View style={[shape, outline, styles.avatarFallback, { backgroundColor: shadeFor(seed, dark) }]} accessibilityLabel={name}>
      <Text style={[styles.avatarText, { fontSize: size * 0.38, color: colors.bg }]}>{initials(name)}</Text>
    </View>
  );
}

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const { colors } = useTheme();
  return <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }, style]}>{children}</View>;
}

export function Divider() {
  const { colors } = useTheme();
  return <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: colors.border }} />;
}

// ------------------------------------------------------------------ states --

export function LoadingView() {
  const { colors } = useTheme();
  return (
    <View style={styles.center} accessibilityLabel="Loading">
      <ActivityIndicator color={colors.text} size="large" />
    </View>
  );
}

export function EmptyState({
  icon,
  title,
  body,
  action,
}: {
  icon: IconName;
  title: string;
  body?: string;
  action?: ReactNode;
}) {
  const { colors } = useTheme();
  return (
    <View style={styles.empty}>
      <View style={[styles.emptyIcon, { backgroundColor: colors.surfaceMuted }]}>
        <Ionicons name={icon} size={28} color={colors.text} />
      </View>
      <Text style={[styles.emptyTitle, { color: colors.text }]}>{title}</Text>
      {body ? <Text style={[type.body, styles.centerText, { color: colors.textMuted }]}>{body}</Text> : null}
      {action ? <View style={{ marginTop: space.md }}>{action}</View> : null}
    </View>
  );
}

export function ErrorView({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <EmptyState
      icon="cloud-offline-outline"
      title="Couldn't load this"
      body={message}
      action={onRetry ? <Button title="Try again" variant="secondary" small onPress={onRetry} /> : undefined}
    />
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', minHeight: 54, paddingHorizontal: space.sm },
  headerSide: { flexDirection: 'row', alignItems: 'center', minWidth: 48, flex: 1 },
  headerTitle: { flex: 3, alignItems: 'center' },
  iconButton: { padding: 6 },
  iconBadge: { position: 'absolute', top: 0, right: -2 },
  badge: {
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 5,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
  },
  badgeText: { fontSize: 10, fontWeight: '800' },
  sectionTitle: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: space.lg,
    paddingTop: space.xl,
    paddingBottom: space.sm,
  },
  button: {
    minHeight: 52,
    borderRadius: radius.pill,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: space.xl,
  },
  buttonSmall: { minHeight: 38, paddingHorizontal: space.lg },
  buttonInner: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  buttonText: { fontSize: 16, fontWeight: '700' },
  buttonTextSmall: { fontSize: 14 },
  field: { gap: 6 },
  fieldNote: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  label: { fontSize: 14, fontWeight: '700' },
  input: { minHeight: 52, borderRadius: radius.md, paddingHorizontal: space.lg, fontSize: 16 },
  inputMultiline: { minHeight: 110, paddingTop: space.md, textAlignVertical: 'top' },
  errorBox: {
    flexDirection: 'row',
    gap: space.sm,
    alignItems: 'flex-start',
    padding: space.md,
    borderRadius: radius.md,
    borderWidth: 1.5,
  },
  segmented: { flexDirection: 'row', borderBottomWidth: StyleSheet.hairlineWidth, paddingHorizontal: space.sm },
  segment: { flex: 1, alignItems: 'center' },
  segmentInner: { flexDirection: 'row', alignItems: 'center', paddingVertical: space.md },
  segmentBar: { height: 3, width: 28, borderRadius: 2 },
  segmentText: { fontSize: 15, fontWeight: '700' },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    borderRadius: radius.pill,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
  },
  chipText: { fontSize: 14, fontWeight: '600' },
  avatarFallback: { alignItems: 'center', justifyContent: 'center' },
  avatarText: { fontWeight: '800' },
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.lg, padding: space.lg },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl },
  centerText: { textAlign: 'center' },
  empty: { alignItems: 'center', paddingHorizontal: space.xl, paddingVertical: space.xxl * 1.5, gap: space.sm },
  emptyIcon: { width: 64, height: 64, borderRadius: 32, alignItems: 'center', justifyContent: 'center', marginBottom: space.sm },
  emptyTitle: { fontSize: 18, fontWeight: '800', textAlign: 'center' },
});
