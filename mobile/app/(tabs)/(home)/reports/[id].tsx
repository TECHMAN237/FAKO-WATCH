import { Image } from 'expo-image';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { CalendarDays, MapPin, Play, RefreshCw } from 'lucide-react-native';
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { AppHeader } from '@/components/navigation/AppHeader';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { PrimaryButton } from '@/components/ui/PrimaryButton';
import { Screen } from '@/components/ui/Screen';
import { SecondaryButton } from '@/components/ui/SecondaryButton';
import { SHAKING_LABEL, SOUND_LABEL, VISIBLE_SIGN_LABEL } from '@/data/reportOptions';
import { zoneName } from '@/data/zones';
import { useNetwork } from '@/store/NetworkProvider';
import { useReports } from '@/store/ReportsProvider';
import { colors, radius, spacing, typography } from '@/theme';
import { formatDateTime } from '@/utils/date';

const OUTCOME_TEXT: Record<string, { label: string; tone: 'green' | 'orange' | 'neutral'; explain: string }> = {
  counts_toward_event: { label: 'Counted in an event', tone: 'green', explain: 'Your report matched our instruments and other reports. It helped confirm an event.' },
  needs_review: { label: 'Under review', tone: 'orange', explain: 'An analyst is checking your report against the instruments.' },
  logged_only: { label: 'Received', tone: 'neutral', explain: 'Your report was recorded. Single reports do not trigger alerts, but they still help us.' },
  received: { label: 'Received', tone: 'neutral', explain: 'Your report reached us. We are comparing it with our instruments and other reports.' },
};

export default function ReportDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { getReport, retryReport } = useReports();
  const { isOnline } = useNetwork();
  const report = id ? getReport(id) : undefined;

  return (
    <View style={styles.root}>
      <AppHeader title="Report details" showBack backFallbackHref="/(tabs)/(home)/reports" style={styles.header} />
      <Screen withTabBar>
        {!report ? (
          <EmptyState title="Report not found" action={<PrimaryButton label="Back to my reports" onPress={() => router.navigate('/(tabs)/(home)/reports')} />} />
        ) : (
          <View>
            <Card>
              <Text style={styles.caption}>Status</Text>
              {report.syncStatus === 'synced' ? (
                <>
                  <Badge label={OUTCOME_TEXT[report.outcome ?? 'received'].label} tone={OUTCOME_TEXT[report.outcome ?? 'received'].tone} style={styles.badge} />
                  <Text style={styles.explain}>{OUTCOME_TEXT[report.outcome ?? 'received'].explain}</Text>
                </>
              ) : report.syncError?.permanent && report.syncStatus === 'failed' ? (
                <>
                  <Badge label="Not accepted" tone="red" style={styles.badge} />
                  <Text style={styles.explain}>The server did not accept this report: {report.syncError.message}</Text>
                  {isOnline ? (
                    <SecondaryButton label="Try again" icon={<RefreshCw size={16} color={colors.text} />} onPress={() => void retryReport(report.id)} style={styles.retry} />
                  ) : null}
                </>
              ) : (
                <>
                  <Badge label={report.syncStatus === 'syncing' ? 'Sending…' : 'Waiting to send'} tone="neutral" style={styles.badge} />
                  <Text style={styles.explain}>
                    {report.syncStatus === 'failed'
                      ? 'The last attempt failed. It will be retried automatically, or you can retry now.'
                      : 'Saved on your phone. It will be sent as soon as you are online.'}
                  </Text>
                  {isOnline && report.syncStatus !== 'syncing' ? (
                    <SecondaryButton label="Retry now" icon={<RefreshCw size={16} color={colors.text} />} onPress={() => void retryReport(report.id)} style={styles.retry} />
                  ) : null}
                </>
              )}
            </Card>

            <View style={styles.infoList}>
              <Info icon={<MapPin size={18} color={colors.primary} />} label="Area" value={`${zoneName(report.zoneId)}${report.gps ? ' · GPS attached' : ''}`} />
              <Info icon={<CalendarDays size={18} color={colors.primary} />} label="Felt at" value={formatDateTime(report.feltAt)} />
              <Info label="Shaking" value={SHAKING_LABEL[report.shaking]} />
              <Info label="Sounds" value={report.sounds.length ? report.sounds.map((s) => SOUND_LABEL[s]).join(', ') : 'None'} />
              <Info label="Visible signs" value={report.visibleSigns.length ? report.visibleSigns.map((v) => VISIBLE_SIGN_LABEL[v]).join(', ') : 'None'} />
            </View>

            {report.description ? (
              <>
                <Text style={styles.sectionTitle}>Your description</Text>
                <Text style={styles.paragraph}>{report.description}</Text>
              </>
            ) : null}

            {report.media.length ? (
              <>
                <Text style={styles.sectionTitle}>Evidence</Text>
                <View style={styles.media}>
                  {report.media.map((m) =>
                    m.type === 'image' ? (
                      <Image key={m.id} source={{ uri: m.uri }} style={styles.thumb} contentFit="cover" />
                    ) : (
                      <View key={m.id} style={[styles.thumb, styles.video]}>
                        <Play size={22} color={colors.white} fill={colors.white} />
                      </View>
                    ),
                  )}
                </View>
              </>
            ) : null}

            <Text style={styles.footnote}>Submitted {formatDateTime(report.submittedAt ?? report.createdAt)}. Reports are averaged by area; a few extreme reports never trigger an alert on their own.</Text>
          </View>
        )}
      </Screen>
    </View>
  );
}

function Info({ icon, label, value }: { icon?: React.ReactNode; label: string; value: string }) {
  return (
    <View style={styles.infoRow}>
      {icon ? <View style={styles.infoIcon}>{icon}</View> : <View style={styles.infoIcon} />}
      <Text style={styles.infoLabel}>{label}</Text>
      <Text style={styles.infoValue}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },
  header: { paddingHorizontal: spacing.md },
  caption: { ...typography.caption },
  badge: { marginTop: spacing.sm },
  explain: { ...typography.bodySecondary, fontSize: 14, marginTop: spacing.sm },
  retry: { marginTop: spacing.md, minHeight: 46 },
  infoList: { marginTop: spacing.lg },
  infoRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.border },
  infoIcon: { width: 26, alignItems: 'center', marginRight: spacing.sm },
  infoLabel: { ...typography.caption, width: 96 },
  infoValue: { ...typography.body, flex: 1, fontWeight: '600' },
  sectionTitle: { ...typography.h3, marginTop: spacing.xxl },
  paragraph: { ...typography.body, marginTop: spacing.sm },
  media: { flexDirection: 'row', flexWrap: 'wrap', marginTop: spacing.md, marginHorizontal: -4 },
  thumb: { width: 92, height: 92, borderRadius: radius.sm, margin: 4, backgroundColor: colors.border },
  video: { backgroundColor: '#3A322C', alignItems: 'center', justifyContent: 'center' },
  footnote: { ...typography.caption, marginTop: spacing.xl, lineHeight: 17 },
});
