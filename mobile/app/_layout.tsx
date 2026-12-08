import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import React, { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import { useDangerAlertOnline } from '@/services/alerts/dangerAlertRuntime';
import { initNotificationsAsync, useCriticalAlertObserver } from '@/services/alerts/notifications';
import { AppProviders } from '@/store/AppProviders';
import { AuthStatus, useAuth } from '@/store/AuthProvider';
import { useNetwork } from '@/store/NetworkProvider';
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
  const { reconnectCount } = useNetwork();
  // Critical and danger alerts (foreground, tap, cold start) open the full-screen alert once the navigator exists.
  useCriticalAlertObserver(status !== 'loading');
  // Danger alerts online: Supabase Realtime + the HTTPS check while the app is open (the push covers the background),
  // deduplicated by alert id; queued acknowledgements are retried.
  useDangerAlertOnline(status !== 'loading', status === 'signed_in', reconnectCount);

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
      {/* Not guarded: an emergency alert must show in every auth state. */}
      <Stack.Screen name="alert/critical" options={{ presentation: 'fullScreenModal', animation: 'fade', gestureEnabled: false, contentStyle: { backgroundColor: '#B00000' } }} />
      <Stack.Screen name="alert/danger" options={{ presentation: 'fullScreenModal', animation: 'fade', gestureEnabled: false, contentStyle: { backgroundColor: '#B00000' } }} />
      <Stack.Screen name="alert/all-clear" options={{ presentation: 'fullScreenModal', animation: 'fade', gestureEnabled: false, contentStyle: { backgroundColor: '#1E7A3E' } }} />
    </Stack>
  );
}

export default function RootLayout() {
  useEffect(() => {
    void initNotificationsAsync();
  }, []);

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
