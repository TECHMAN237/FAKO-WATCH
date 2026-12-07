import { CloudOff, RefreshCw } from 'lucide-react-native';
import React from 'react';
import { StyleSheet, Text, View, ViewStyle } from 'react-native';
import { colors, radius, spacing } from '@/theme';
import { useNetwork } from '@/store/NetworkProvider';
import { useReports } from '@/store/ReportsProvider';

interface OfflineIndicatorProps {
  style?: ViewStyle;
}

/** Shows an "offline" banner, and a "syncing" banner while queued reports are sent. */
export function OfflineIndicator({ style }: OfflineIndicatorProps) {
  const { isOnline } = useNetwork();
  const { queuedCount, isSyncing } = useReports();

  if (isOnline === false) {
    return (
      <View style={[styles.base, styles.offline, style]} accessibilityLiveRegion="polite">
        <CloudOff size={16} color={colors.text} />
        <Text style={styles.text}>
          You are offline. {queuedCount > 0 ? `${queuedCount} report${queuedCount > 1 ? 's' : ''} will be sent when you reconnect.` : 'Reports will be saved on your phone.'}
        </Text>
      </View>
    );
  }
  if (isSyncing) {
    return (
      <View style={[styles.base, styles.syncing, style]} accessibilityLiveRegion="polite">
        <RefreshCw size={16} color={colors.primaryDeep} />
        <Text style={[styles.text, { color: colors.primaryDeep }]}>Sending your saved reports…</Text>
      </View>
    );
  }
  return null;
}

const styles = StyleSheet.create({
  base: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    borderRadius: radius.md,
    borderWidth: 1,
  },
  offline: { backgroundColor: '#F3EFE9', borderColor: colors.border },
  syncing: { backgroundColor: colors.primarySofter, borderColor: '#F7D9C7' },
  text: { flex: 1, marginLeft: spacing.sm, fontSize: 13, fontWeight: '500', color: colors.text },
});
