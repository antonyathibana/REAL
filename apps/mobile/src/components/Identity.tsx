import { StyleSheet, Text, View, type StyleProp, type TextStyle } from 'react-native';
import type { Badges } from '@app/types';
import { useTheme } from '../theme';
import { VerifiedBadge } from './ui';

/**
 * REAL identity is a real name and a verified tick, nothing else: no
 * @username, department, course or year next to a person.
 *
 * Every campus account is a verified student (it proved a college email),
 * so the tick appears for them; identity and official verification count too.
 */
export function isVerified(badges: Badges): boolean {
  return badges.student || badges.identity || badges.official;
}

/** "Priya Sharma ✓" — the one way a person is named across the app. */
export function PersonName({
  name,
  badges,
  size = 15,
  onPress,
  style,
}: {
  name: string;
  badges: Badges;
  size?: number;
  onPress?: () => void;
  style?: StyleProp<TextStyle>;
}) {
  const { colors } = useTheme();
  return (
    <View style={styles.line}>
      <Text
        style={[{ color: colors.text, fontSize: size, fontWeight: '800', flexShrink: 1 }, style]}
        numberOfLines={1}
        onPress={onPress}
        suppressHighlighting
      >
        {name}
      </Text>
      {isVerified(badges) ? <VerifiedBadge size={Math.round(size * 0.95)} label="Verified student" /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  line: { flexDirection: 'row', alignItems: 'center', gap: 4, flexShrink: 1 },
});
