import { Stack } from 'expo-router';
import React from 'react';
import { colors } from '@/theme';

export const unstable_settings = {
  anchor: 'index',
};

/** Notifications tab stack: inbox → alert / weekly report details. */
export default function NotificationsStackLayout() {
  return <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.background } }} />;
}
