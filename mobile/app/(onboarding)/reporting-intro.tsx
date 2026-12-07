import { useRouter } from 'expo-router';
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { IMAGES } from '@/assets';
import { OnboardingSlide } from '@/components/onboarding/OnboardingSlide';
import { colors, radius, spacing } from '@/theme';
import { useAuth } from '@/store/AuthProvider';

/** Screen 4 — Report What You Feel. */
export default function ReportingIntroScreen() {
  const router = useRouter();
  const { completeOnboarding } = useAuth();
  return (
    <OnboardingSlide
      image={IMAGES.phoneHand}
      title="Report What You Felt"
      description="Help improve detection by sharing what you experienced: shaking, sounds, visible signs."
      step={3}
      total={4}
      onNext={() => router.push('/(onboarding)/updates')}
      onSkip={() => void completeOnboarding()}
      overlay={
        <View style={styles.mock}>
          <Text style={styles.mockTitle}>Shaking level</Text>
          {['Light', 'Moderate', 'Strong'].map((label) => (
            <View key={label} style={[styles.mockRow, label === 'Strong' && styles.mockRowActive]}>
              <Text style={[styles.mockRowText, label === 'Strong' && styles.mockRowTextActive]}>{label}</Text>
            </View>
          ))}
        </View>
      }
    />
  );
}

const styles = StyleSheet.create({
  mock: {
    alignSelf: 'flex-end',
    width: 150,
    backgroundColor: 'rgba(255,255,255,0.94)',
    borderRadius: radius.lg,
    padding: spacing.md,
  },
  mockTitle: { fontSize: 12, fontWeight: '700', color: colors.text, marginBottom: spacing.sm },
  mockRow: { backgroundColor: '#F1EDE7', borderRadius: radius.pill, paddingVertical: 7, paddingHorizontal: 12, marginBottom: 6 },
  mockRowActive: { backgroundColor: colors.primary },
  mockRowText: { fontSize: 12, fontWeight: '600', color: colors.text },
  mockRowTextActive: { color: colors.white },
});
