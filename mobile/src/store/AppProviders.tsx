import React from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AuthProvider } from './AuthProvider';
import { ContentProvider } from './ContentProvider';
import { NetworkProvider } from './NetworkProvider';
import { ReportsProvider } from './ReportsProvider';

export function AppProviders({ children }: { children: React.ReactNode }) {
  return (
    <SafeAreaProvider>
      <NetworkProvider>
        <AuthProvider>
          <ContentProvider>
            <ReportsProvider>{children}</ReportsProvider>
          </ContentProvider>
        </AuthProvider>
      </NetworkProvider>
    </SafeAreaProvider>
  );
}
