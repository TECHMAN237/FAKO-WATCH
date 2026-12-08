import * as Location from 'expo-location';
import { useFocusEffect, useRouter } from 'expo-router';
import { ArrowRight, LocateFixed, MapPin, Trash2 } from 'lucide-react-native';
import React, { useCallback, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { ReportProgress } from '@/components/report/ReportProgress';
import { ZoneSelector } from '@/components/report/ZoneSelector';
import { OfflineIndicator } from '@/components/ui/OfflineIndicator';
import { PrimaryButton } from '@/components/ui/PrimaryButton';
import { Screen } from '@/components/ui/Screen';
import { SectionTitle } from '@/components/ui/SectionTitle';
import { useReports } from '@/store/ReportsProvider';
import { colors, radius, spacing, typography } from '@/theme';
import { locationStepSchema } from '@/validation/report';

/** Step 1 — Where did you feel it? */
export default function ReportLocationScreen() {
  const router = useRouter();
  const { draft, updateDraft, resetDraft, startReport } = useReports();
  const [error, setError] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);

  // Opening the form on a fresh draft sets the time felt to now (not when the app was opened).
  useFocusEffect(
    useCallback(() => {
      startReport();
    }, [startReport]),
  );

  const hasDraftContent = draft.zoneId || draft.shaking || draft.description || draft.media.length > 0;

  const useGps = async () => {
    setLocating(true);
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') {
        Alert.alert('Location permission', 'Fako Watch only uses your location to place your report more precisely. You can still pick your area manually.');
        return;
      }
      const position = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      updateDraft({
        gps: { latitude: position.coords.latitude, longitude: position.coords.longitude, accuracy: position.coords.accuracy ?? undefined },
      });
    } catch (e) {
      console.warn('[report] gps failed', e);
      Alert.alert('Location unavailable', 'We could not read your position. Pick your area manually instead.');
    } finally {
      setLocating(false);
    }
  };

  const next = () => {
    const result = locationStepSchema.safeParse({ zoneId: draft.zoneId ?? undefined, gps: draft.gps });
    if (!result.success) {
      setError(result.error.issues[0]?.message ?? 'Select your area.');
      return;
    }
    setError(null);
    router.push('/(tabs)/report/details');
  };

  const discard = () =>
    Alert.alert('Discard this report?', 'Everything you entered will be removed.', [
      { text: 'Keep', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: resetDraft },
    ]);

  return (
    <View style={styles.root}>
      <Screen withTabBar footer={<PrimaryButton label="Next" onPress={next} icon={<ArrowRight size={18} color={colors.white} />} />}>
        <View style={styles.titleRow}>
          <Text style={styles.pageTitle}>Report What You Felt</Text>
          {hasDraftContent ? (
            <Pressable accessibilityRole="button" accessibilityLabel="Discard draft" onPress={discard} hitSlop={8} style={styles.discard}>
              <Trash2 size={20} color={colors.textSecondary} />
            </Pressable>
          ) : null}
        </View>
        <OfflineIndicator style={styles.offline} />
        <ReportProgress step={1} />
        <SectionTitle icon={<MapPin size={20} color={colors.primary} />} title="Where did you feel it?" subtitle="Select your area" />

        <View style={styles.zones}>
          <ZoneSelector
            value={draft.zoneId}
            onChange={(zoneId) => {
              setError(null);
              updateDraft({ zoneId });
            }}
          />
        </View>
        {error ? <Text style={styles.error}>{error}</Text> : null}

        <Pressable accessibilityRole="button" onPress={() => void useGps()} disabled={locating} style={({ pressed }) => [styles.gps, pressed && styles.pressed]}>
          <View style={styles.gpsIcon}>
            <LocateFixed size={20} color={colors.primary} />
          </View>
          <View style={styles.gpsTexts}>
            <Text style={styles.gpsTitle}>{draft.gps ? 'GPS location attached' : 'Add my GPS location'}</Text>
            <Text style={styles.gpsHint}>
              {locating
                ? 'Reading your position…'
                : draft.gps
                  ? `${draft.gps.latitude.toFixed(4)}, ${draft.gps.longitude.toFixed(4)} · tap to refresh`
                  : 'Optional. Helps analysts locate the tremor more precisely.'}
            </Text>
          </View>
          {draft.gps ? (
            <Pressable accessibilityRole="button" accessibilityLabel="Remove GPS location" hitSlop={8} onPress={() => updateDraft({ gps: undefined })}>
              <Text style={styles.remove}>Remove</Text>
            </Pressable>
          ) : null}
        </Pressable>

        <Text style={styles.privacy}>Your phone number is never shown publicly. Locations are kept at area level unless you add GPS.</Text>
      </Screen>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },
  titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: spacing.sm },
  pageTitle: { ...typography.h2, flex: 1, marginRight: spacing.sm },
  discard: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  offline: { marginBottom: spacing.md },
  zones: { marginTop: spacing.lg },
  error: { ...typography.caption, color: colors.danger, marginTop: spacing.sm },
  gps: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: spacing.xl,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: spacing.md,
  },
  pressed: { opacity: 0.85 },
  gpsIcon: { width: 40, height: 40, borderRadius: 12, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
  gpsTexts: { flex: 1, marginLeft: spacing.md },
  gpsTitle: { ...typography.label },
  gpsHint: { ...typography.caption, marginTop: 2 },
  remove: { ...typography.caption, color: colors.primaryDeep, fontWeight: '700', marginLeft: spacing.sm },
  privacy: { ...typography.caption, marginTop: spacing.lg, lineHeight: 17 },
});
