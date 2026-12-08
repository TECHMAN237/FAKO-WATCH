import { useLocalSearchParams, useRouter } from 'expo-router';
import { AlertCircle, Check, CloudOff, Info } from 'lucide-react-native';
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated, { FadeInDown, ZoomIn } from 'react-native-reanimated';
import { AppHeader } from '@/components/navigation/AppHeader';
import { ReportProgress } from '@/components/report/ReportProgress';
import { PrimaryButton } from '@/components/ui/PrimaryButton';
import { Screen } from '@/components/ui/Screen';
import { SecondaryButton } from '@/components/ui/SecondaryButton';
import { useNetwork } from '@/store/NetworkProvider';
import { useReports } from '@/store/ReportsProvider';
import { colors, radius, spacing, typography } from '@/theme';

/** Step 3 — Report Submitted (or saved offline, or refused by the server). */
export default function ReportSubmittedScreen() {
  const router = useRouter();
  const { mode } = useLocalSearchParams<{ mode?: string }>();
  const { lastSubmitted } = useReports();
  const { isOnline } = useNetwork();
  const queued = mode === 'queued';
  const failed = mode === 'failed';

  const title = failed ? 'Report Not Accepted' : queued ? 'Report Saved' : 'Report Submitted';
  const message = failed
    ? `The server did not accept this report: ${(lastSubmitted?.syncError?.message ?? 'unknown reason').replace(/\.$/, '')}. It stays in My Reports.`
    : queued
      ? `${isOnline === false ? 'You are offline. ' : 'We could not reach the server. '}Your report is saved on your phone with the time you felt the event, and it will be sent automatically.`
      : 'Our analysts have received your report and will take it into consideration.';

  const done = () => {
    router.dismissAll();
    router.navigate('/(tabs)/(home)');
  };

  const viewReports = () => {
    router.dismissAll();
    router.navigate('/(tabs)/(home)/reports');
  };

  return (
    <View style={styles.root}>
      <AppHeader title="Report What You Felt" style={styles.header} />
      <Screen withTabBar footer={<PrimaryButton label="Done" onPress={done} />}>
        <ReportProgress step={3} />
        <View style={styles.center}>
          <Animated.View entering={ZoomIn.duration(500)} style={styles.badge}>
            {failed ? (
              <AlertCircle size={42} color={colors.danger} strokeWidth={2.5} />
            ) : queued ? (
              <CloudOff size={40} color={colors.primary} strokeWidth={2.5} />
            ) : (
              <Check size={44} color={colors.primary} strokeWidth={3} />
            )}
          </Animated.View>
          <Animated.Text entering={FadeInDown.delay(150).duration(400)} style={styles.title}>
            {title}
          </Animated.Text>
          <Animated.Text entering={FadeInDown.delay(220).duration(400)} style={styles.thanks}>
            Thank you!
          </Animated.Text>
          <Animated.Text entering={FadeInDown.delay(280).duration(400)} style={styles.message}>
            {message}
          </Animated.Text>

          <Animated.View entering={FadeInDown.delay(360).duration(400)} style={styles.note}>
            <Info size={18} color={colors.textSecondary} />
            <Text style={styles.noteText}>You'll be notified if this report contributes to an official update or alert.</Text>
          </Animated.View>

          <SecondaryButton label="View my reports" variant="ghost" onPress={viewReports} style={styles.secondary} />
        </View>
      </Screen>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },
  header: { paddingHorizontal: spacing.md },
  center: { alignItems: 'center', paddingTop: spacing.huge, paddingHorizontal: spacing.sm },
  badge: { width: 96, height: 96, borderRadius: 48, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
  title: { ...typography.h1, marginTop: spacing.xl, textAlign: 'center' },
  thanks: { ...typography.title, color: colors.textSecondary, marginTop: spacing.sm },
  message: { ...typography.body, textAlign: 'center', marginTop: spacing.sm, color: colors.text },
  note: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: spacing.md,
    marginTop: spacing.xxl,
  },
  noteText: { ...typography.caption, flex: 1, marginLeft: spacing.sm, lineHeight: 17 },
  secondary: { marginTop: spacing.md },
});
