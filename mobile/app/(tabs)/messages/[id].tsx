import { useLocalSearchParams, useRouter } from 'expo-router';
import { CalendarDays, Clock3, MapPin, Share2, ShieldCheck, Target } from 'lucide-react-native';
import React, { useEffect, useMemo, useState } from 'react';
import { Share, StyleSheet, Text, View } from 'react-native';
import { SeismicIcon } from '@/components/activity/SeismicIcon';
import { AppHeader } from '@/components/navigation/AppHeader';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconButton } from '@/components/ui/IconButton';
import { LoadingState } from '@/components/ui/LoadingState';
import { PrimaryButton } from '@/components/ui/PrimaryButton';
import { Screen } from '@/components/ui/Screen';
import { zoneNames } from '@/data/zones';
import { getContentService } from '@/services/content/ContentService';
import { useAuth } from '@/store/AuthProvider';
import { useContent } from '@/store/ContentProvider';
import { colors, radius, spacing, typography } from '@/theme';
import { ACTIVITY_CLASSIFICATION, Alert as AlertModel, AppMessage, Language, WeeklyReport } from '@/types/models';
import { formatDateTime, formatPeriod } from '@/utils/date';

type Detail =
  | { kind: 'alert'; alert: AlertModel }
  | { kind: 'weekly'; report: WeeklyReport }
  | { kind: 'update'; message: AppMessage }
  | { kind: 'missing' };

/** Alert Details / Weekly Report details, opened from the Messages inbox or Home. */
export default function MessageDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { messages, markRead } = useContent();
  const { user } = useAuth();
  const Message = useMemo(() => messages.find((n) => n.id === id), [messages, id]);
  const [detail, setDetail] = useState<Detail | null>(null);

  useEffect(() => {
    if (!Message) {
      setDetail({ kind: 'missing' });
      return;
    }
    if (!Message.read) markRead(Message.id);
    let cancelled = false;
    const service = getContentService();
    const language = user?.language ?? 'en';
    (async () => {
      if (Message.kind === 'report_update') {
        setDetail({ kind: 'update', message: Message });
      } else if (Message.alertId) {
        const alert = await service.getAlert(Message.alertId, language);
        if (!cancelled) setDetail(alert ? { kind: 'alert', alert } : { kind: 'missing' });
      } else if (Message.weeklyReportId) {
        const report = await service.getWeeklyReport(Message.weeklyReportId, language);
        if (!cancelled) setDetail(report ? { kind: 'weekly', report } : { kind: 'missing' });
      } else {
        setDetail({ kind: 'missing' });
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Message?.id]);

  const share = async () => {
    if (!detail || detail.kind === 'missing' || detail.kind === 'update') return;
    const fr = user?.language === 'fr';
    const message = detail.kind === 'alert' ? (fr ? detail.alert.messageFr : detail.alert.messageEn) : fr ? detail.report.summaryFr : detail.report.summaryEn;
    try {
      await Share.share({ message });
    } catch {
      // user dismissed
    }
  };

  const title = Message?.kind === 'weekly' ? 'Weekly Report' : Message?.kind === 'report_update' ? 'Your Report' : 'Alert Details';

  return (
    <View style={styles.root}>
      <AppHeader
        title={title}
        showBack
        backFallbackHref="/(tabs)/messages"
        style={styles.header}
        right={detail && (detail.kind === 'alert' || detail.kind === 'weekly') ? <IconButton accessibilityLabel="Share" onPress={() => void share()} icon={<Share2 size={22} color={colors.text} />} /> : null}
      />
      <Screen withTabBar>
        {!detail ? (
          <LoadingState message="Loading details…" />
        ) : detail.kind === 'missing' ? (
          <EmptyState title="Message not found" message="This update is no longer available." action={<PrimaryButton label="Back to Messages" onPress={() => router.navigate('/(tabs)/messages')} />} />
        ) : detail.kind === 'update' ? (
          <View>
            <Card tone="soft" style={styles.identCard}>
              <Text style={styles.identLabel}>{detail.message.title}</Text>
              <Text style={styles.paragraph}>{detail.message.body || detail.message.headline}</Text>
              <Text style={styles.updateTime}>{formatDateTime(detail.message.sentAt)}</Text>
            </Card>
            <PrimaryButton label="See my reports" onPress={() => router.navigate('/(tabs)/(home)/reports')} style={styles.updateButton} />
          </View>
        ) : detail.kind === 'alert' ? (
          <AlertDetails alert={detail.alert} language={user?.language ?? 'en'} />
        ) : (
          <WeeklyDetails report={detail.report} language={user?.language ?? 'en'} />
        )}
      </Screen>
    </View>
  );
}

function AlertDetails({ alert, language }: { alert: AlertModel; language: Language }) {
  const classification = ACTIVITY_CLASSIFICATION[alert.activityLevel];
  const isAllClear = alert.status === 'all_clear';
  return (
    <View>
      {alert.exercise ? <ExerciseBanner /> : null}
      {/* Section 1 — Alert identification */}
      <Card tone="soft" style={styles.identCard}>
        <View style={styles.identRow}>
          <SeismicIcon size={22} framed frameColor={colors.card} />
          <View style={styles.identTexts}>
            <Text style={styles.identLabel}>{isAllClear ? 'Back to Normal' : 'Activity Update'}</Text>
            <Text style={styles.identTitle}>
              Level {alert.activityLevel} – {classification}
            </Text>
          </View>
        </View>
      </Card>

      {/* Section 2 — Event information */}
      <View style={styles.infoList}>
        <InfoRow icon={<CalendarDays size={18} color={colors.primary} />} label={formatDateTime(alert.issuedAt)} />
        <InfoRow icon={<MapPin size={18} color={colors.primary} />} label={zoneNames(alert.zoneIds)} />
        {alert.confidence !== null ? <InfoRow icon={<Target size={18} color={colors.primary} />} label="Confidence" value={`${alert.confidence}%`} /> : null}
      </View>

      {/* Section 3 — What is happening? */}
      <Text style={styles.sectionTitle}>What is happening?</Text>
      <Text style={styles.paragraph}>{alert.whatIsHappening}</Text>

      {/* Section 4 — What you should do */}
      <Card tone="soft" style={styles.adviceCard}>
        <View style={styles.adviceHeader}>
          <ShieldCheck size={20} color={colors.primary} />
          <Text style={styles.adviceTitle}>What you should do</Text>
        </View>
        {alert.whatToDo.map((line) => (
          <View key={line} style={styles.adviceRow}>
            <View style={styles.bullet} />
            <Text style={styles.adviceText}>{line}</Text>
          </View>
        ))}
      </Card>

      <Text style={styles.smsLabel}>SMS sent to affected zones ({language === 'fr' ? 'Français' : 'English'})</Text>
      <View style={styles.smsBubble}>
        <Text style={styles.smsText}>{language === 'fr' ? alert.messageFr : alert.messageEn}</Text>
      </View>
      <Text style={styles.disclaimer}>Fako Watch rates current seismic activity. It does not predict eruptions and is not an official civil protection alert.</Text>
    </View>
  );
}

function WeeklyDetails({ report, language }: { report: WeeklyReport; language: Language }) {
  const classification = ACTIVITY_CLASSIFICATION[report.activityLevel];
  return (
    <View>
      {report.exercise ? <ExerciseBanner /> : null}
      <Card tone="soft" style={styles.identCard}>
        <View style={styles.identRow}>
          <View style={[styles.weeklyIcon]}>
            <CalendarDays size={22} color="#3B5BA9" />
          </View>
          <View style={styles.identTexts}>
            <Text style={styles.identLabel}>Weekly Report</Text>
            <Text style={styles.identTitle}>{formatPeriod(report.weekStart, report.weekEnd)}</Text>
          </View>
        </View>
      </Card>

      <View style={styles.infoList}>
        <InfoRow icon={<SeismicIcon size={18} />} label="Activity Level" value={`${report.activityLevel} / 5 · ${classification}`} />
        {report.confidence !== null ? <InfoRow icon={<Target size={18} color={colors.primary} />} label="Confidence" value={`${report.confidence}%`} /> : null}
        {report.tremorCount !== null ? (
          <InfoRow
            icon={<Clock3 size={18} color={colors.primary} />}
            label="Tremors this week"
            value={`${report.tremorCount}${report.feltInTown === null ? '' : report.feltInTown ? ' · some felt in town' : ' · none felt in town'}`}
          />
        ) : null}
      </View>

      <Text style={styles.sectionTitle}>Summary</Text>
      <Text style={styles.paragraph}>{language === 'fr' ? report.summaryFr : report.summaryEn}</Text>

      <Card tone="soft" style={styles.adviceCard}>
        <View style={styles.adviceHeader}>
          <ShieldCheck size={20} color={colors.primary} />
          <Text style={styles.adviceTitle}>What you should do</Text>
        </View>
        {report.whatToDo.map((line) => (
          <View key={line} style={styles.adviceRow}>
            <View style={styles.bullet} />
            <Text style={styles.adviceText}>{line}</Text>
          </View>
        ))}
      </Card>
      <Text style={styles.disclaimer}>Fako Watch rates current seismic activity. It does not predict eruptions and is not an official civil protection alert.</Text>
    </View>
  );
}

/** Simulations and drills: labelled in words (not colour only) so they are never read as real. */
function ExerciseBanner() {
  return (
    <View style={styles.exercise} accessible accessibilityRole="text" accessibilityLabel="Exercise. This is a drill, not a real alert.">
      <Text style={styles.exerciseTitle}>EXERCISE – NOT A REAL ALERT</Text>
      <Text style={styles.exerciseText}>This message comes from a drill or simulation.</Text>
    </View>
  );
}

function InfoRow({ icon, label, value }: { icon: React.ReactNode; label: string; value?: string }) {
  return (
    <View style={styles.infoRow}>
      <View style={styles.infoIcon}>{icon}</View>
      <Text style={styles.infoLabel}>{label}</Text>
      {value ? (
        <View style={styles.infoValuePill}>
          <Text style={styles.infoValue}>{value}</Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },
  header: { paddingHorizontal: spacing.md },
  identCard: { paddingVertical: spacing.lg },
  updateTime: { ...typography.caption, marginTop: spacing.md },
  updateButton: { marginTop: spacing.xl },
  exercise: { borderWidth: 2, borderColor: colors.text, borderStyle: 'dashed', borderRadius: radius.md, padding: spacing.md, marginBottom: spacing.md, backgroundColor: '#FFF6D6' },
  exerciseTitle: { fontSize: 15, fontWeight: '900', color: colors.text, letterSpacing: 0.5 },
  exerciseText: { ...typography.caption, color: colors.text, marginTop: 2 },
  identRow: { flexDirection: 'row', alignItems: 'center' },
  identTexts: { marginLeft: spacing.md, flex: 1 },
  identLabel: { ...typography.label, color: colors.textSecondary },
  identTitle: { fontSize: 20, fontWeight: '800', color: colors.text, marginTop: 2 },
  weeklyIcon: { width: 44, height: 44, borderRadius: 22, backgroundColor: colors.card, alignItems: 'center', justifyContent: 'center' },
  infoList: { marginTop: spacing.lg },
  infoRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.border },
  infoIcon: { width: 28, alignItems: 'center', marginRight: spacing.sm },
  infoLabel: { ...typography.body, flex: 1, fontWeight: '500' },
  infoValuePill: { backgroundColor: colors.primarySoft, paddingHorizontal: 12, paddingVertical: 5, borderRadius: radius.pill },
  infoValue: { color: colors.primaryDeep, fontWeight: '800', fontSize: 14 },
  sectionTitle: { ...typography.h3, marginTop: spacing.xxl },
  paragraph: { ...typography.body, marginTop: spacing.sm, color: colors.text },
  adviceCard: { marginTop: spacing.xl },
  adviceHeader: { flexDirection: 'row', alignItems: 'center', marginBottom: spacing.sm },
  adviceTitle: { ...typography.title, color: colors.primaryDeep, marginLeft: spacing.sm },
  adviceRow: { flexDirection: 'row', alignItems: 'flex-start', marginTop: spacing.sm },
  bullet: { width: 7, height: 7, borderRadius: 4, backgroundColor: colors.primary, marginTop: 7, marginRight: spacing.md },
  adviceText: { ...typography.body, flex: 1 },
  smsLabel: { ...typography.caption, marginTop: spacing.xxl, marginBottom: spacing.sm },
  smsBubble: { backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, borderRadius: radius.lg, padding: spacing.lg },
  smsText: { ...typography.body, fontSize: 14, lineHeight: 21 },
  disclaimer: { ...typography.caption, marginTop: spacing.xl, lineHeight: 17 },
});
