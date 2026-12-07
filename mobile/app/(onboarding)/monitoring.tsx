import { useRouter } from 'expo-router';
import React from 'react';
import { IMAGES } from '@/assets';
import { OnboardingSlide } from '@/components/onboarding/OnboardingSlide';
import { useAuth } from '@/store/AuthProvider';

/** Screen 3 — Real-time Monitoring. */
export default function MonitoringScreen() {
  const router = useRouter();
  const { completeOnboarding } = useAuth();
  return (
    <OnboardingSlide
      image={IMAGES.station}
      title="Real-time Monitoring"
      description="Data from seismic stations and seismoscopes around Mount Cameroon, checked against each other."
      step={2}
      total={4}
      onNext={() => router.push('/(onboarding)/reporting-intro')}
      onSkip={() => void completeOnboarding()}
    />
  );
}
