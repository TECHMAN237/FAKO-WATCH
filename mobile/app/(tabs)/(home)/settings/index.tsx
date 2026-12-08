import { useRouter } from 'expo-router';
import { BellRing, Bell, ChevronRight, Globe, LogOut, MapPin, RotateCcw, Siren, WifiOff } from 'lucide-react-native';
import React from 'react';
import { Alert, Platform, Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import { scheduleDemoCriticalNotificationAsync } from '@/services/alerts/notifications';
import { AppHeader } from '@/components/navigation/AppHeader';
import { Chip } from '@/components/ui/Chip';
import { Screen } from '@/components/ui/Screen';
import { ZONES, zoneName } from '@/data/zones';
import { useAuth } from '@/store/AuthProvider';
import { useNetwork } from '@/store/NetworkProvider';
import { useReports } from '@/store/ReportsProvider';
import { colors, radius, shadows, spacing, typography } from '@/theme';
import { ZoneId } from '@/types/models';

/** App Settings — language, zone, alert subscriptions, offline test switch, sign out. */
export default function SettingsScreen() {
  const router = useRouter();
  const { user, updateProfile, signOut, resetOnboarding } = useAuth();
  const { simulateOffline, setSimulateOffline, isOnline } = useNetwork();
  const { queuedCount } = useReports();

  if (!user) return null;

  // Saved on the server (upsert-profile); the change is undone and explained if it fails.
  const save = (patch: Parameters<typeof updateProfile>[0]) =>
    updateProfile(patch).catch((e: unknown) =>
      Alert.alert('Setting not saved', e instanceof Error ? e.message : 'Check your connection and try again.'),
    );

  const toggleZone = (zone: ZoneId) => {
    const current = user.alertSubscriptions;
    const next = current.includes(zone) ? current.filter((z) => z !== zone) : [...current, zone];
    void save({ alertSubscriptions: next });
  };

  const confirmSignOut = () =>
    Alert.alert('Sign out?', queuedCount > 0 ? `${queuedCount} report(s) are still waiting to be sent. They stay saved on this phone.` : 'You will need your phone number to sign in again.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Sign out', style: 'destructive', onPress: () => void signOut() },
    ]);

  // Local only: plays the siren and opens the alert screen in DEMO mode. Nothing is sent to the server.
  const testAlarm = () => router.push({ pathname: '/alert/critical', params: { level: '4', demo: '1' } });

  const testAlertNotification = async () => {
    try {
      const ok = await scheduleDemoCriticalNotificationAsync(10);
      Alert.alert(
        ok ? 'Test notification in 10 s' : 'Notifications are off',
        ok ? 'Stay here to see it open the alert screen, or lock the phone and tap the notification. Nothing is sent to the server.' : 'Allow notifications for Fako Watch in your phone settings.',
      );
    } catch (error) {
      Alert.alert('Could not schedule the test', error instanceof Error ? error.message : 'Please try again.');
    }
  };

  const replayOnboarding = async () => {
    await resetOnboarding();
    Alert.alert('Done', 'The introduction will show again after you sign out and restart the app.');
  };

  return (
    <View style={styles.root}>
      <AppHeader title="App Settings" showBack backFallbackHref="/(tabs)/(home)/profile" style={styles.header} />
      <Screen withTabBar>
        <Text style={styles.sectionLabel}>Messages</Text>
        <View style={styles.group}>
          <View style={[styles.row, styles.rowBorder]}>
            <Globe size={20} color={colors.text} />
            <Text style={styles.rowLabel}>Language</Text>
            <View style={styles.inlineChips}>
              <Chip label="English" size="sm" selected={user.language === 'en'} onPress={() => void save({ language: 'en' })} style={styles.chip} />
              <Chip label="Français" size="sm" selected={user.language === 'fr'} onPress={() => void save({ language: 'fr' })} />
            </View>
          </View>
          <Pressable accessibilityRole="button" onPress={() => router.push('/(tabs)/(home)/profile/edit')} style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
            <MapPin size={20} color={colors.text} />
            <Text style={styles.rowLabel}>My area</Text>
            <Text style={styles.rowValue}>{user.zoneId ? zoneName(user.zoneId) : 'Not set'}</Text>
            <ChevronRight size={20} color={colors.textMuted} />
          </Pressable>
        </View>

        <Text style={styles.sectionLabel}>Alert subscriptions</Text>
        <Text style={styles.sectionHint}>Choose the areas you want SMS alerts for. Alerts go only to affected zones.</Text>
        <View style={styles.zoneWrap}>
          {ZONES.filter((z) => z.id !== 'other').map((z) => (
            <Chip key={z.id} label={z.name} size="sm" selected={user.alertSubscriptions.includes(z.id)} onPress={() => toggleZone(z.id)} icon={<Bell size={12} color={user.alertSubscriptions.includes(z.id) ? colors.white : colors.textSecondary} />} style={styles.zoneChip} />
          ))}
        </View>

        <Text style={styles.sectionLabel}>Emergency alarm</Text>
        <View style={styles.group}>
          <Pressable
            accessibilityRole="button"
            accessibilityHint="Plays the siren and shows the emergency alert screen in demo mode. Nothing is sent."
            onPress={testAlarm}
            style={({ pressed }) => [styles.row, Platform.OS !== 'web' && styles.rowBorder, pressed && styles.pressed]}
          >
            <Siren size={20} color={colors.danger} />
            <View style={styles.rowTexts}>
              <Text style={[styles.rowLabelPlain, { color: colors.danger }]}>Test alarm</Text>
              <Text style={styles.rowSub}>Siren and alert screen, demo only. Nothing is sent.</Text>
            </View>
            <ChevronRight size={20} color={colors.textMuted} />
          </Pressable>
          {Platform.OS !== 'web' ? (
            <Pressable accessibilityRole="button" onPress={() => void testAlertNotification()} style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
              <BellRing size={20} color={colors.text} />
              <View style={styles.rowTexts}>
                <Text style={styles.rowLabelPlain}>Test alert notification</Text>
                <Text style={styles.rowSub}>A local demo notification in 10 s. Nothing is sent.</Text>
              </View>
              <ChevronRight size={20} color={colors.textMuted} />
            </Pressable>
          ) : null}
        </View>

        <Text style={styles.sectionLabel}>Offline</Text>
        <View style={styles.group}>
          <View style={styles.row}>
            <WifiOff size={20} color={colors.text} />
            <View style={styles.rowTexts}>
              <Text style={styles.rowLabel}>Simulate offline mode</Text>
              <Text style={styles.rowSub}>{isOnline === false ? 'App is offline. Reports are queued.' : 'Test the report queue without turning off your data.'}</Text>
            </View>
            <Switch value={simulateOffline} onValueChange={setSimulateOffline} trackColor={{ true: colors.primary, false: colors.borderStrong }} thumbColor={colors.white} />
          </View>
        </View>

        <Text style={styles.sectionLabel}>Account</Text>
        <View style={styles.group}>
          <Pressable accessibilityRole="button" onPress={() => void replayOnboarding()} style={({ pressed }) => [styles.row, styles.rowBorder, pressed && styles.pressed]}>
            <RotateCcw size={20} color={colors.text} />
            <Text style={styles.rowLabel}>Show introduction again</Text>
            <ChevronRight size={20} color={colors.textMuted} />
          </Pressable>
          <Pressable accessibilityRole="button" onPress={confirmSignOut} style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
            <LogOut size={20} color={colors.danger} />
            <Text style={[styles.rowLabel, { color: colors.danger }]}>Sign out</Text>
          </Pressable>
        </View>

        <Text style={styles.version}>Fako Watch · hackathon build · not an official civil protection service</Text>
      </Screen>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },
  header: { paddingHorizontal: spacing.md },
  sectionLabel: { ...typography.label, color: colors.textSecondary, textTransform: 'uppercase', letterSpacing: 0.6, fontSize: 12, marginTop: spacing.xl, marginBottom: spacing.sm },
  sectionHint: { ...typography.caption, marginBottom: spacing.md },
  group: { backgroundColor: colors.card, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, ...shadows.card },
  row: { flexDirection: 'row', alignItems: 'center', paddingVertical: 14, paddingHorizontal: spacing.lg },
  rowBorder: { borderBottomWidth: 1, borderBottomColor: colors.border },
  pressed: { opacity: 0.8 },
  rowTexts: { flex: 1, marginLeft: spacing.md },
  rowLabel: { ...typography.body, fontWeight: '600', flex: 1, marginLeft: spacing.md },
  rowLabelPlain: { ...typography.body, fontWeight: '600' },
  rowSub: { ...typography.caption, marginTop: 2 },
  rowValue: { ...typography.bodySecondary, marginRight: spacing.sm },
  inlineChips: { flexDirection: 'row' },
  chip: { marginRight: spacing.xs },
  zoneWrap: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -4 },
  zoneChip: { margin: 4 },
  version: { ...typography.caption, textAlign: 'center', marginTop: spacing.xxxl },
});
