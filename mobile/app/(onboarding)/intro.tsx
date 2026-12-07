import { useRouter } from 'expo-router';
import React from 'react';
import { IMAGES } from '@/assets';
import { OnboardingSlide } from '@/components/onboarding/OnboardingSlide';
import { useAuth } from '@/store/AuthProvider';

/** Screen 2 — Fako Watch introduction. */
export default function IntroScreen() {
  const router = useRouter();
  const { completeOnboarding } = useAuth();
  return (
    <OnboardingSlide
      image={IMAGES.mountainSummit}
      title="Fako Watch"
      description="Your area, at a glance."
      step={1}
      total={4}
      onNext={() => router.push('/(onboarding)/monitoring')}
      onSkip={() => void completeOnboarding()}
    />
  );
}
