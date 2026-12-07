import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { useRouter } from 'expo-router';
import React, { useEffect } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, { Easing, FadeIn, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { IMAGES } from '@/assets';
import { LogoMark } from '@/components/brand/BrandLogo';
import { colors, radius, spacing } from '@/theme';

const SPLASH_DURATION_MS = 2200;

/** Screen 1 — branded splash with a progress animation, then on to the introduction. */
export default function SplashScreenRoute() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const progress = useSharedValue(0);

  useEffect(() => {
    progress.value = withTiming(1, { duration: SPLASH_DURATION_MS - 200, easing: Easing.inOut(Easing.cubic) });
    const timer = setTimeout(() => router.replace('/(onboarding)/intro'), SPLASH_DURATION_MS);
    return () => clearTimeout(timer);
  }, [progress, router]);

  const barStyle = useAnimatedStyle(() => ({ width: `${progress.value * 100}%` }));

  return (
    <View style={styles.root}>
      <Image source={IMAGES.mountainSunset} style={StyleSheet.absoluteFill} contentFit="cover" />
      <LinearGradient colors={['rgba(0,0,0,0.55)', 'rgba(0,0,0,0.15)', 'rgba(0,0,0,0.75)']} locations={[0, 0.45, 1]} style={StyleSheet.absoluteFill} />
      <Animated.View entering={FadeIn.duration(600)} style={[styles.center, { paddingTop: insets.top }]}>
        <LogoMark size={88} />
        <Text style={styles.title}>Fako Watch</Text>
        <Text style={styles.subtitle}>Mount Cameroon{'\n'}Seismic Activity Monitor</Text>
      </Animated.View>
      <View style={[styles.bottom, { paddingBottom: insets.bottom + spacing.huge }]}>
        <View style={styles.track}>
          <Animated.View style={[styles.fill, barStyle]} />
        </View>
        <Text style={styles.loading}>Preparing your area…</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#1A120C' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.xxl },
  title: { color: colors.white, fontSize: 36, fontWeight: '800', marginTop: spacing.lg, letterSpacing: -0.5 },
  subtitle: { color: 'rgba(255,255,255,0.85)', fontSize: 16, lineHeight: 23, textAlign: 'center', marginTop: spacing.sm },
  bottom: { paddingHorizontal: spacing.huge, alignItems: 'center' },
  track: { width: '100%', height: 5, borderRadius: radius.pill, backgroundColor: 'rgba(255,255,255,0.25)', overflow: 'hidden' },
  fill: { height: '100%', backgroundColor: colors.primary, borderRadius: radius.pill },
  loading: { color: 'rgba(255,255,255,0.75)', fontSize: 13, marginTop: spacing.md, fontWeight: '500' },
});
