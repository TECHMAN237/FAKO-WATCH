import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { IMAGES } from '@/assets';
import { LogoMark } from '@/components/brand/BrandLogo';
import { OnboardingSlide } from '@/components/onboarding/OnboardingSlide';
import { colors, radius, spacing } from '@/theme';
import { useAuth } from '@/store/AuthProvider';

/** Screen 5 — Stay Informed. "Get Started" completes onboarding and leads to phone sign-in. */
export default function UpdatesScreen() {
  const { completeOnboarding } = useAuth();
  return (
    <OnboardingSlide
      image={IMAGES.villageRoad}
      title="Stay Informed"
      description="Get simple alerts and weekly updates in English and French, even offline."
      step={4}
      total={4}
      ctaLabel="Get Started"
      ctaVariant="primary"
      onNext={() => void completeOnboarding()}
      overlay={
        <View style={styles.notice}>
          <View style={styles.noticeIcon}>
            <LogoMark size={18} color={colors.white} />
          </View>
          <View style={styles.noticeTexts}>
            <Text style={styles.noticeTitle}>Fako Watch Update</Text>
            <Text style={styles.noticeBody}>Stay informed with clear alerts and weekly reports in English and French.</Text>
          </View>
        </View>
      }
    />
  );
}

const styles = StyleSheet.create({
  notice: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(255,255,255,0.94)',
    borderRadius: radius.lg,
    padding: spacing.md,
  },
  noticeIcon: { width: 36, height: 36, borderRadius: 10, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  noticeTexts: { flex: 1, marginLeft: spacing.md },
  noticeTitle: { fontSize: 13, fontWeight: '700', color: colors.text },
  noticeBody: { fontSize: 12, color: colors.textSecondary, marginTop: 2, lineHeight: 16 },
});
