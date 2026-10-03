import { Text, type StyleProp, type TextStyle } from 'react-native';
import { router } from 'expo-router';
import { useTheme } from '../theme';

const TOKEN = /(#[A-Za-z0-9_]{1,50}|@[a-z0-9_]{3,24})/g;

/** Post and comment text with tappable #hashtags and @mentions (bold, so no colour is needed). */
export function RichText({
  text,
  style,
  numberOfLines,
}: {
  text: string;
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
}) {
  const { colors } = useTheme();
  const parts = text.split(TOKEN);
  return (
    <Text style={[{ color: colors.text, fontSize: 15, lineHeight: 21 }, style]} numberOfLines={numberOfLines}>
      {parts.map((part, i) => {
        if (i % 2 === 0) return part;
        const isTag = part.startsWith('#');
        return (
          <Text
            key={i}
            style={{ color: colors.text, fontWeight: '800' }}
            onPress={() =>
              isTag
                ? router.push({ pathname: '/hashtag/[tag]', params: { tag: part.slice(1).toLowerCase() } })
                : router.push({ pathname: '/user/[username]', params: { username: part.slice(1) } })
            }
            accessibilityRole="link"
          >
            {part}
          </Text>
        );
      })}
    </Text>
  );
}
