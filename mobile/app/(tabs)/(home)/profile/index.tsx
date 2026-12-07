import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import { useRouter } from 'expo-router';
import { BadgeCheck, Camera, ChevronRight, FileText, MapPin, Pencil, Phone, Settings } from 'lucide-react-native';
import React, { useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { IMAGES } from '@/assets';
import { AppHeader } from '@/components/navigation/AppHeader';
import { Avatar } from '@/components/navigation/ProfileAvatarButton';
import { Badge } from '@/components/ui/Badge';
import { IconButton } from '@/components/ui/IconButton';
import { Screen } from '@/components/ui/Screen';
import { useAuth } from '@/store/AuthProvider';
import { useReports } from '@/store/ReportsProvider';
import { colors, radius, shadows, spacing, typography } from '@/theme';
import { formatE164ForDisplay } from '@/utils/phone';

const COVER_HEIGHT = 190;

/** My Profile — opened from the circular avatar in the Home header. */
export default function ProfileScreen() {
  const router = useRouter();
  const { user, updateProfile } = useAuth();
  const { reports } = useReports();
  const [changingPhoto, setChangingPhoto] = useState(false);

  const changePhoto = async () => {
    setChangingPhoto(true);
    try {
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) {
        Alert.alert('Permission needed', 'Allow photo access to change your profile picture.');
        return;
      }
      const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsEditing: true, aspect: [1, 1], quality: 0.7 });
      if (result.canceled) return;
      await updateProfile({ photoUri: result.assets[0].uri });
    } catch (e) {
      console.warn('[profile] photo change failed', e);
    } finally {
      setChangingPhoto(false);
    }
  };

  if (!user) return null;

  return (
    <View style={styles.root}>
      <View style={styles.cover}>
        <Image source={IMAGES.mountainSlopes} style={StyleSheet.absoluteFill} contentFit="cover" />
        <AppHeader
          transparent
          showBack
          backFallbackHref="/(tabs)/(home)"
          style={styles.header}
          right={<IconButton accessibilityLabel="Edit profile" variant="light" onPress={() => router.push('/(tabs)/(home)/profile/edit')} icon={<Pencil size={18} color={colors.text} />} />}
        />
      </View>

      <Screen withTabBar contentStyle={styles.content}>
        <View style={styles.avatarWrap}>
          <View style={styles.avatarRing}>
            <Avatar uri={user.photoUri} name={user.fullName} size={104} />
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel="Change profile photo" onPress={() => void changePhoto()} disabled={changingPhoto} style={({ pressed }) => [styles.camera, pressed && styles.pressed]}>
            <Camera size={16} color={colors.white} />
          </Pressable>
        </View>
        <Text style={styles.name}>{user.fullName ?? 'Add your name'}</Text>
        {user.trustedObserver ? <Badge label="Trusted Observer" tone="orange" icon={<BadgeCheck size={14} color={colors.primaryDeep} />} style={styles.badge} /> : <Badge label="Resident" tone="neutral" style={styles.badge} />}

        <View style={styles.list}>
          <Row icon={<Phone size={20} color={colors.text} />} label={formatE164ForDisplay(user.phoneNumber)} trailing={user.phoneVerified ? <Badge label="Verified" tone="green" icon={<BadgeCheck size={12} color={colors.success} />} /> : null} />
          <Row icon={<MapPin size={20} color={colors.text} />} label={user.locationLabel ?? 'Add your location'} onPress={() => router.push('/(tabs)/(home)/profile/edit')} />
          <Row icon={<FileText size={20} color={colors.text} />} label="My Reports" sublabel={`${reports.length} report${reports.length === 1 ? '' : 's'}`} onPress={() => router.push('/(tabs)/(home)/reports')} />
          <Row icon={<Settings size={20} color={colors.text} />} label="App Settings" onPress={() => router.push('/(tabs)/(home)/settings')} last />
        </View>
      </Screen>
    </View>
  );
}

function Row({ icon, label, sublabel, trailing, onPress, last }: { icon: React.ReactNode; label: string; sublabel?: string; trailing?: React.ReactNode; onPress?: () => void; last?: boolean }) {
  const content = (
    <View style={[styles.row, !last && styles.rowBorder]}>
      <View style={styles.rowIcon}>{icon}</View>
      <View style={styles.rowTexts}>
        <Text style={styles.rowLabel}>{label}</Text>
        {sublabel ? <Text style={styles.rowSub}>{sublabel}</Text> : null}
      </View>
      {trailing ?? (onPress ? <ChevronRight size={20} color={colors.textMuted} /> : null)}
    </View>
  );
  if (!onPress) return content;
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [pressed && styles.pressed]}>
      {content}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },
  cover: { height: COVER_HEIGHT, backgroundColor: colors.border },
  header: { paddingHorizontal: spacing.md },
  content: { paddingTop: 0 },
  avatarWrap: { alignSelf: 'center', marginTop: -56 },
  avatarRing: { padding: 4, borderRadius: 60, backgroundColor: colors.background },
  camera: {
    position: 'absolute',
    right: 2,
    bottom: 6,
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: colors.background,
  },
  pressed: { opacity: 0.8 },
  name: { ...typography.h2, textAlign: 'center', marginTop: spacing.sm },
  badge: { alignSelf: 'center', marginTop: spacing.sm },
  list: { marginTop: spacing.xxl, backgroundColor: colors.card, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, ...shadows.card },
  row: { flexDirection: 'row', alignItems: 'center', paddingVertical: 15, paddingHorizontal: spacing.lg },
  rowBorder: { borderBottomWidth: 1, borderBottomColor: colors.border },
  rowIcon: { width: 28, marginRight: spacing.md, alignItems: 'center' },
  rowTexts: { flex: 1 },
  rowLabel: { ...typography.body, fontWeight: '600' },
  rowSub: { ...typography.caption, marginTop: 1 },
});
