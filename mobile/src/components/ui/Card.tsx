import React from 'react';
import { Pressable, StyleSheet, View, ViewProps, ViewStyle } from 'react-native';
import { colors, radius, shadows, spacing } from '@/theme';

interface CardProps extends ViewProps {
  children: React.ReactNode;
  onPress?: () => void;
  tone?: 'default' | 'soft' | 'success';
  padded?: boolean;
  style?: ViewStyle;
}

export function Card({ children, onPress, tone = 'default', padded = true, style, ...rest }: CardProps) {
  const toneStyle = tone === 'soft' ? styles.soft : tone === 'success' ? styles.success : styles.default;
  const content = (
    <View style={[styles.base, toneStyle, padded && styles.padded, shadows.card, style]} {...rest}>
      {children}
    </View>
  );
  if (!onPress) return content;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" style={({ pressed }) => [pressed && styles.pressed]}>
      {content}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: { borderRadius: radius.lg, borderWidth: 1 },
  default: { backgroundColor: colors.card, borderColor: colors.border },
  soft: { backgroundColor: colors.primarySofter, borderColor: '#F7D9C7' },
  success: { backgroundColor: colors.successSoft, borderColor: '#CDEBD8' },
  padded: { padding: spacing.lg },
  pressed: { opacity: 0.92 },
});
