import { useFocusEffect, useRouter } from 'expo-router';
import { ChevronRight, CloudOff, FileText, RefreshCw } from 'lucide-react-native';
import React, { useCallback } from 'react';
import { Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { AppHeader } from '@/components/navigation/AppHeader';
import { Badge } from '@/components/ui/Badge';
import { EmptyState } from '@/components/ui/EmptyState';
import { OfflineIndicator } from '@/components/ui/OfflineIndicator';
import { PrimaryButton } from '@/components/ui/PrimaryButton';
import { Screen } from '@/components/ui/Screen';
import { SHAKING_LABEL } from '@/data/reportOptions';
import { zoneName } from '@/data/zones';
import { useReports } from '@/store/ReportsProvider';
import { colors, radius, shadows, spacing, typography } from '@/theme';
import { EyewitnessReport } from '@/types/models';
import { formatDateTimeShort } from '@/utils/date';

function statusBadge(r: EyewitnessReport) {
  switch (r.syncStatus) {
    case 'failed':
      if (r.syncError?.permanent) return <Badge label="Not accepted" tone="red" />;
      return <Badge label="Waiting to send" tone="neutral" icon={<CloudOff size={12} color={colors.textSecondary} />} />;
    case 'queued':
      return <Badge label="Waiting to send" tone="neutral" icon={<CloudOff size={12} color={colors.textSecondary} />} />;
    case 'syncing':
      return <Badge label="Sending…" tone="orange" icon={<RefreshCw size={12} color={colors.primaryDeep} />} />;
    case 'synced':
    default:
      switch (r.outcome) {
        case 'counts_toward_event':
          return <Badge label={r.statusLabel ?? 'Counted in an event'} tone="green" />;
        case 'needs_review':
          return <Badge label={r.statusLabel ?? 'Under review'} tone="orange" />;
        case 'logged_only':
          return <Badge label={r.statusLabel ?? 'Received'} tone="neutral" />;
        default:
          return <Badge label={r.statusLabel ?? 'Received'} tone="neutral" />;
      }
  }
}

const CHANNEL_LABEL: Record<string, string> = { sms: 'SMS', ussd: 'USSD', web: 'Web' };

export default function MyReportsScreen() {
  const router = useRouter();
  const { reports, isRefreshing, refreshFromServer } = useReports();

  // Statuses change on the server (linked to an event, reviewed): read them each time the list opens.
  useFocusEffect(
    useCallback(() => {
      void refreshFromServer();
    }, [refreshFromServer]),
  );

  return (
    <View style={styles.root}>
      <AppHeader title="My Reports" showBack backFallbackHref="/(tabs)/(home)/profile" style={styles.header} />
      <Screen withTabBar refreshControl={<RefreshControl refreshing={isRefreshing} onRefresh={() => void refreshFromServer()} tintColor={colors.primary} />}>
        <OfflineIndicator style={styles.offline} />
        {reports.length === 0 ? (
          <EmptyState
            icon={<FileText size={28} color={colors.primary} />}
            title="No reports yet"
            message="When you report what you felt, your reports and their status will appear here."
            action={<PrimaryButton label="Report What You Felt" onPress={() => router.navigate('/(tabs)/report')} />}
          />
        ) : (
          reports.map((r) => (
            <Pressable
              key={r.id}
              accessibilityRole="button"
              onPress={() => router.push({ pathname: '/(tabs)/(home)/reports/[id]', params: { id: r.id } })}
              style={({ pressed }) => [styles.card, shadows.card, pressed && styles.pressed]}
            >
              <View style={styles.cardTexts}>
                <Text style={styles.cardTitle}>
                  {SHAKING_LABEL[r.shaking]} · {zoneName(r.zoneId)}
                </Text>
                <Text style={styles.cardMeta}>
                  Felt {formatDateTimeShort(r.feltAt)}
                  {r.channel && CHANNEL_LABEL[r.channel] ? ` · sent by ${CHANNEL_LABEL[r.channel]}` : ''}
                </Text>
                <View style={styles.badgeRow}>{statusBadge(r)}</View>
              </View>
              <ChevronRight size={20} color={colors.textMuted} />
            </Pressable>
          ))
        )}
      </Screen>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },
  header: { paddingHorizontal: spacing.md },
  offline: { marginBottom: spacing.md },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    padding: spacing.lg,
    marginBottom: spacing.md,
  },
  pressed: { opacity: 0.9 },
  cardTexts: { flex: 1, marginRight: spacing.sm },
  cardTitle: { ...typography.title },
  cardMeta: { ...typography.caption, marginTop: 2 },
  badgeRow: { marginTop: spacing.sm },
});
