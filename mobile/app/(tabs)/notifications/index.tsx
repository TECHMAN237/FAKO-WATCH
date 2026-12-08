import { useRouter } from 'expo-router';
import { BellOff, CheckCheck } from 'lucide-react-native';
import React, { useMemo, useState } from 'react';
import { Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { AppHeader } from '@/components/navigation/AppHeader';
import { NotificationCard } from '@/components/notifications/NotificationCard';
import { Chip } from '@/components/ui/Chip';
import { EmptyState } from '@/components/ui/EmptyState';
import { LoadingState } from '@/components/ui/LoadingState';
import { OfflineIndicator } from '@/components/ui/OfflineIndicator';
import { Screen } from '@/components/ui/Screen';
import { useContent } from '@/store/ContentProvider';
import { colors, spacing, typography } from '@/theme';
import { NotificationKind } from '@/types/models';
import { formatDateTimeShort } from '@/utils/date';

type Filter = 'all' | 'activity' | 'weekly';

const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'activity', label: 'Activity' },
  { id: 'weekly', label: 'Weekly' },
];

function matches(filter: Filter, kind: NotificationKind): boolean {
  if (filter === 'all') return true;
  if (filter === 'activity') return kind === 'activity' || kind === 'alert' || kind === 'all_clear';
  return kind === 'weekly';
}

export default function NotificationsScreen() {
  const router = useRouter();
  const { notifications, notificationsLoading, unreadCount, refresh, markAllRead, stale, lastFetchedAt } = useContent();
  const [filter, setFilter] = useState<Filter>('all');

  const visible = useMemo(() => notifications.filter((n) => matches(filter, n.kind)), [notifications, filter]);
  const loading = notificationsLoading && notifications.length === 0;

  return (
    <View style={styles.root}>
      <AppHeader
        title="Notifications"
        style={styles.header}
        right={
          unreadCount > 0 ? (
            <Pressable accessibilityRole="button" accessibilityLabel="Mark all as read" onPress={markAllRead} hitSlop={8} style={styles.markAll}>
              <CheckCheck size={18} color={colors.primaryDeep} />
            </Pressable>
          ) : null
        }
      />
      <Screen withTabBar refreshControl={<RefreshControl refreshing={notificationsLoading && notifications.length > 0} onRefresh={() => void refresh()} tintColor={colors.primary} />}>
        <OfflineIndicator style={styles.offline} />
        {stale && notifications.length > 0 ? (
          <Text style={styles.stale}>Saved messages{lastFetchedAt ? ` from ${formatDateTimeShort(lastFetchedAt)}` : ''}: they may not be up to date.</Text>
        ) : null}
        <View style={styles.filters}>
          {FILTERS.map((f) => (
            <Chip key={f.id} label={f.label} size="sm" selected={filter === f.id} onPress={() => setFilter(f.id)} style={styles.filterChip} />
          ))}
        </View>

        {loading ? (
          <LoadingState message="Loading your inbox…" />
        ) : visible.length === 0 ? (
          <EmptyState
            icon={<BellOff size={28} color={colors.primary} />}
            title="Nothing here yet"
            message={filter === 'weekly' ? 'Weekly reports arrive every Monday morning.' : 'Activity updates will appear here as soon as they are published.'}
          />
        ) : (
          visible.map((n) => (
            <NotificationCard key={n.id} notification={n} onPress={() => router.push({ pathname: '/(tabs)/notifications/[id]', params: { id: n.id } })} />
          ))
        )}
        <Text style={styles.footnote}>Fako Watch messages only. Alerts also arrive by SMS so they reach you without internet.</Text>
      </Screen>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },
  header: { paddingHorizontal: spacing.md },
  markAll: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  offline: { marginBottom: spacing.md },
  stale: { ...typography.caption, fontWeight: '600', marginBottom: spacing.md },
  filters: { flexDirection: 'row', marginBottom: spacing.lg },
  filterChip: { marginRight: spacing.sm },
  footnote: { ...typography.caption, textAlign: 'center', marginTop: spacing.lg, paddingHorizontal: spacing.lg },
});
