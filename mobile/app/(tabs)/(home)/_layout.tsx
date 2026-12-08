import { Stack } from 'expo-router';
import React from 'react';
import { AppHeader } from '@/components/navigation/AppHeader';
import { colors } from '@/theme';

export const unstable_settings = {
  anchor: 'index',
};

/** Home tab stack: Home, Profile, Reports, Settings. */
export default function HomeStackLayout() {
  return (
    <Stack
      screenOptions={{
        contentStyle: { backgroundColor: colors.background },
        headerShown: false,
      }}
    >
      <Stack.Screen name="index" options={{ headerShown: true, header: () => <AppHeader /> }} />
    </Stack>
  );
}
