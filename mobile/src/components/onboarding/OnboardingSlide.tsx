import { Image, ImageSource } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, { FadeInDown, FadeInUp } from 'react-native-reanimated';
import { PrimaryButton } from '@/components/ui/PrimaryButton';
import { SecondaryButton } from '@/components/ui/SecondaryButton';
import { colors, radius, spacing } from '@/theme';

interface OnboardingSlideProps {
  image: ImageSource;
  title: string;
  description: string;
  step: number;
  total: number;
  ctaLabel?: string;
  onNext: () => void;
  onSkip?: () => void;
  /** Overlay element rendered on top of the photo (e.g. a notification mock-up). */
  overlay?: React.ReactNode;
  /** 'light' CTA = translucent white button; 'primary' = orange button. */
  ctaVariant?: 'light' | 'primary';
}

export function OnboardingSlide({ image, title, description, step, total, ctaLabel = 'Continue', onNext, onSkip, overlay, ctaVariant = 'light' }: OnboardingSlideProps) {
  const insets = useSafeAreaInsets();
  return (
    <View style={styles.root}>
      <Image source={image} style={StyleSheet.absoluteFill} contentFit="cover" transition={400} cachePolicy="memory-disk" />
      <LinearGradient colors={['rgba(0,0,0,0.05)', 'rgba(0,0,0,0.25)', 'rgba(0,0,0,0.88)']} locations={[0, 0.45, 1]} style={StyleSheet.absoluteFill} />

      {onSkip ? (
        <View style={[styles.skipRow, { top: insets.top + spacing.sm }]}>
          <SecondaryButton label="Skip" variant="ghost" onPress={onSkip} style={styles.skip} />
        </View>
      ) : null}

      {overlay ? <View style={[styles.overlay, { top: insets.top + 90 }]}>{overlay}</View> : null}

      <View style={[styles.bottom, { paddingBottom: insets.bottom + spacing.xl }]}>
        <Animated.Text entering={FadeInUp.duration(450)} style={styles.title}>
          {title}
        </Animated.Text>
        <Animated.Text entering={FadeInUp.delay(80).duration(450)} style={styles.description}>
          {description}
        </Animated.Text>
        <View style={styles.dots} accessibilityLabel={`Step ${step} of ${total}`}>
          {Array.from({ length: total }).map((_, i) => (
            <View key={i} style={[styles.dot, i === step - 1 ? styles.dotActive : styles.dotIdle]} />
          ))}
        </View>
        <Animated.View entering={FadeInDown.delay(120).duration(450)}>
          {ctaVariant === 'primary' ? (
            <PrimaryButton label={ctaLabel} onPress={onNext} />
          ) : (
            <SecondaryButton label={ctaLabel} variant="light" onPress={onNext} />
          )}
        </Animated.View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#1A120C' },
  skipRow: { position: 'absolute', right: spacing.md, zIndex: 2 },
  skip: { paddingHorizontal: spacing.md },
  overlay: { position: 'absolute', left: spacing.xl, right: spacing.xl },
  bottom: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: spacing.xxl },
  title: { color: colors.white, fontSize: 30, fontWeight: '800', textAlign: 'center', letterSpacing: -0.4 },
  description: { color: 'rgba(255,255,255,0.86)', fontSize: 15.5, lineHeight: 22, textAlign: 'center', marginTop: spacing.sm },
  dots: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', marginVertical: spacing.xl },
  dot: { height: 7, borderRadius: radius.pill, marginHorizontal: 3 },
  dotActive: { width: 20, backgroundColor: colors.primary },
  dotIdle: { width: 7, backgroundColor: 'rgba(255,255,255,0.5)' },
});
