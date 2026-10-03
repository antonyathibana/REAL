import type { ReactNode } from 'react';
import { KeyboardAvoidingView, ScrollView, StyleSheet, View } from 'react-native';
import { space } from '../theme';
import { Body, Header, Screen, Title } from './ui';

/** Shared frame for the sign-in, sign-up and onboarding steps. */
export function AuthLayout({
  title,
  subtitle,
  step,
  back = true,
  children,
}: {
  title: string;
  subtitle?: ReactNode;
  step?: string;
  back?: boolean;
  children: ReactNode;
}) {
  return (
    <Screen>
      {back ? <Header back subtitle={step} /> : null}
      <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <View style={styles.heading}>
            <Title>{title}</Title>
            {subtitle ? <Body muted>{subtitle}</Body> : null}
          </View>
          {children}
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { padding: space.xl, gap: space.lg, paddingBottom: space.xxl * 2 },
  heading: { gap: space.sm, marginBottom: space.sm },
});
