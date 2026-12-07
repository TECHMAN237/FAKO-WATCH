import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import React, { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import { AppProviders } from '@/store/AppProviders';
import { AuthStatus, useAuth } from '@/store/AuthProvider';
import { colors } from '@/theme';

// Keep the native splash visible until persisted auth/onboarding state is restored.
SplashScreen.preventAutoHideAsync().catch(() => undefined);

/** The only group that may be shown for a given auth state. Every guard redirects here. */
const HOME_FOR_STATUS: Record<Exclude<AuthStatus, 'loading'>, string> = {
  onboarding: '/(onboarding)/splash',
  signed_out: '/(auth)/login',
  signed_in: '/(tabs)/(home)',
};

function RootNavigator() {
  const { status } = useAuth();

  useEffect(() => {
    if (status !== 'loading') SplashScreen.hideAsync().catch(() => undefined);
  }, [status]);

  if (status === 'loading') {
    return <View style={styles.loading} />;
  }

  const home = HOME_FOR_STATUS[status];

  return (
    <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.background }, animation: 'fade' }}>
      {/* Exactly one group is mounted per auth state; any other route redirects to that group. */}
      <Stack.Protected guard={status === 'onboarding'} redirectTo={home}>
        <Stack.Screen name="(onboarding)" />
      </Stack.Protected>
      <Stack.Protected guard={status === 'signed_out'} redirectTo={home}>
        <Stack.Screen name="(auth)" />
      </Stack.Protected>
      <Stack.Protected guard={status === 'signed_in'} redirectTo={home}>
        <Stack.Screen name="(tabs)" />
      </Stack.Protected>
    </Stack>
  );
}

export default function RootLayout() {
  return (
    <AppProviders>
      <StatusBar style="dark" />
      <RootNavigator />
    </AppProviders>
  );
}

const styles = StyleSheet.create({
  loading: { flex: 1, backgroundColor: colors.background },
});
