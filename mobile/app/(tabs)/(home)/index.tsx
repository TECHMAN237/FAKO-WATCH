import { useRouter } from 'expo-router';
import { ChevronRight, PencilLine } from 'lucide-react-native';
import React, { useMemo } from 'react';
import { Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { IMAGES } from '@/assets';
import { ActivityCarousel, CarouselSlide } from '@/components/activity/ActivityCarousel';
import { ActivityLevelCard } from '@/components/activity/ActivityLevelCard';
import { BrandLockup } from '@/components/brand/BrandLogo';
import { AppHeader } from '@/components/navigation/AppHeader';
import { ProfileAvatarButton } from '@/components/navigation/ProfileAvatarButton';
import { NotificationCard } from '@/components/notifications/NotificationCard';
import { OfflineIndicator } from '@/components/ui/OfflineIndicator';
import { PrimaryButton } from '@/components/ui/PrimaryButton';
import { Screen } from '@/components/ui/Screen';
import { zoneName } from '@/data/zones';
import { useAuth } from '@/store/AuthProvider';
import { useContent } from '@/store/ContentProvider';
import { colors, spacing, typography } from '@/theme';
import { greetingForHour } from '@/utils/date';

const SLIDES: CarouselSlide[] = [
  { id: 'summit', image: IMAGES.mountainSummit, caption: 'Mount Cameroon summit' },
  { id: 'trail', image: IMAGES.mountainTrail, caption: 'Upper slopes' },
  { id: 'tiko', image: IMAGES.villageRoad, caption: 'Seen from Tiko' },
];

export default function HomeScreen() {
  const router = useRouter();
  const { user } = useAuth();
  const { activity, activityLoading, notifications, refresh, stale } = useContent();

  const latest = useMemo(() => notifications.slice(0, 2), [notifications]);
  const greeting = `${greetingForHour(new Date().getHours())},`;
  const place = user?.zoneId ? zoneName(user.zoneId) : 'Buea';

  return (
    <View style={styles.root}>
      <AppHeader left={<BrandLockup size="sm" />} right={<ProfileAvatarButton />} style={styles.header} />
      <Screen withTabBar refreshControl={<RefreshControl refreshing={activityLoading} onRefresh={() => void refresh()} tintColor={colors.primary} />}>
        <OfflineIndicator style={styles.offline} />

        <Text style={styles.greeting}>
          {greeting} {place}. 👋
        </Text>
        <Text style={styles.intro}>Here is the latest activity around Mount Cameroon.</Text>

        <View style={styles.carousel}>
          <ActivityCarousel slides={SLIDES} />
        </View>

        <View style={styles.activity}>
          <ActivityLevelCard status={activity} stale={stale} />
        </View>

        <PrimaryButton
          label="Report What You Felt"
          onPress={() => router.navigate('/(tabs)/report')}
          icon={<PencilLine size={18} color={colors.white} />}
          iconPosition="left"
          style={styles.cta}
        />

        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>Latest updates</Text>
          <Pressable accessibilityRole="button" onPress={() => router.navigate('/(tabs)/notifications')} hitSlop={8} style={styles.seeAll}>
            <Text style={styles.seeAllText}>See all</Text>
            <ChevronRight size={16} color={colors.primaryDeep} />
          </Pressable>
        </View>
        {latest.map((n) => (
          <NotificationCard key={n.id} notification={n} onPress={() => router.push({ pathname: '/(tabs)/notifications/[id]', params: { id: n.id } })} />
        ))}
      </Screen>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },
  header: { paddingHorizontal: spacing.xl },
  offline: { marginBottom: spacing.md },
  greeting: { ...typography.h1 },
  intro: { ...typography.bodySecondary, marginTop: spacing.xs },
  carousel: { marginTop: spacing.lg },
  activity: { marginTop: spacing.lg },
  cta: { marginTop: spacing.xl },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: spacing.xxl, marginBottom: spacing.md },
  sectionTitle: { ...typography.h3 },
  seeAll: { flexDirection: 'row', alignItems: 'center' },
  seeAllText: { ...typography.label, color: colors.primaryDeep },
});
