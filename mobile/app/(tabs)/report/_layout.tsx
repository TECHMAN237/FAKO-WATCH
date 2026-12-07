import { Stack } from 'expo-router';
import React from 'react';
import { colors } from '@/theme';

export const unstable_settings = {
  anchor: 'index',
};

/** Report tab stack: Step 1 (location) → Step 2 (details) → Step 3 (confirmation). */
export default function ReportStackLayout() {
  return <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.background } }} />;
}
