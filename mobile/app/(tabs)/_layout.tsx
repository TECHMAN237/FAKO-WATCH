import { Tabs } from 'expo-router/js-tabs';
import { StatusBar } from 'expo-status-bar';
import React from 'react';
import { BottomNavigation } from '@/components/navigation/BottomNavigation';
import { colors } from '@/theme';

export const unstable_settings = {
  anchor: '(home)',
};

/** Main application: three tabs (Home, Messages, Report) with a floating pill tab bar. */
export default function TabsLayout() {
  return (
    <>
      <StatusBar style="dark" />
      <Tabs
        tabBar={(props) => <BottomNavigation {...props} />}
        backBehavior="initialRoute"
        screenOptions={{
          headerShown: false,
          sceneStyle: { backgroundColor: colors.background },
          lazy: true,
        }}
      >
        <Tabs.Screen name="(home)" options={{ title: 'Home' }} />
        <Tabs.Screen name="messages" options={{ title: 'Messages' }} />
        <Tabs.Screen name="report" options={{ title: 'Report' }} />
      </Tabs>
    </>
  );
}
