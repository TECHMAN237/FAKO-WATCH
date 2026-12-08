import { Stack } from 'expo-router';
import React from 'react';
import { AppHeader } from '@/components/navigation/AppHeader';
import { colors } from '@/theme';

export const unstable_settings = {
  anchor: 'index',
};

/** Messages tab stack: inbox and details. */
export default function MessagesStackLayout() {
  return (
    <Stack
      screenOptions={{
        contentStyle: { backgroundColor: colors.background },
        header: ({ navigation, back }) => (
          <AppHeader showBack={!!back} onBack={navigation.goBack} showLogo showProfile />
        ),
      }}
    >
      <Stack.Screen name="index" options={{ header: () => <AppHeader /> }} />
    </Stack>
  );
}
