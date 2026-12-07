import { Stack } from 'expo-router';
import React from 'react';
import { colors } from '@/theme';

export const unstable_settings = {
  anchor: 'index',
};

/** Home tab stack: Home → Profile → Edit / My Reports / Settings. */
export default function HomeStackLayout() {
  return <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.background } }} />;
}
