import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { Redirect } from 'expo-router';
import { ErrorView, Screen } from '../src/components/ui';
import { Wordmark } from '../src/components/Wordmark';
import { errorMessage } from '../src/lib/api';
import { API_URL } from '../src/lib/config';
import { useMe } from '../src/lib/queries';
import { space, useTheme } from '../src/theme';

/** Entry point: send the student to sign-in, onboarding or Home. */
export default function Index() {
  const { colors } = useTheme();
  const me = useMe();

  if (me.isPending) {
    return (
      <Screen>
        <View style={styles.center}>
          <Wordmark height={56} />
          <ActivityIndicator color={colors.text} style={{ marginTop: space.xl }} />
        </View>
      </Screen>
    );
  }

  if (me.isError) {
    return (
      <Screen>
        <View style={styles.center}>
          <Wordmark height={44} />
          <ErrorView message={errorMessage(me.error)} onRetry={() => void me.refetch()} />
          {__DEV__ ? <Text style={[styles.dev, { color: colors.textMuted }]}>API: {API_URL}</Text> : null}
        </View>
      </Screen>
    );
  }

  if (!me.data) return <Redirect href="/welcome" />;
  if (me.data.campus && !me.data.campus.onboarded) return <Redirect href="/onboarding" />;
  return <Redirect href="/home" />;
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl },
  dev: { fontSize: 12, textAlign: 'center' },
});
